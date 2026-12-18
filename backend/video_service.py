"""Видео из YouTube, VK Video и RuTube: загрузка аудио и конспект с таймкодами."""

from __future__ import annotations

import logging
import math
import re
import subprocess
import tempfile
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator
from urllib.parse import parse_qs, urlparse

import yt_dlp
from yt_dlp.utils import YoutubeDLError

from backend.ai_service import (
    has_ai_api_key,
    summarize_video_transcript,
    transcribe_audio,
)
from backend.schemas import PlatformName, VideoChapter, VideoSummaryResponse

logger = logging.getLogger(__name__)

MAX_AUDIO_BYTES = 25 * 1024 * 1024
# Скачиваем только аудио: даже длинный ролик не тянет видео целиком.
MAX_SOURCE_BYTES = 2 * 1024 * 1024 * 1024
MIN_AUDIO_BITRATE_KBPS = 24
MAX_AUDIO_BITRATE_KBPS = 48

_YOUTUBE_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "www.youtu.be",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
}
_VK_HOSTS = {
    "vk.com",
    "www.vk.com",
    "m.vk.com",
    "vk.ru",
    "www.vk.ru",
    "m.vk.ru",
    "vkvideo.ru",
    "www.vkvideo.ru",
    "m.vkvideo.ru",
}
_RUTUBE_HOSTS = {"rutube.ru", "www.rutube.ru", "m.rutube.ru"}

PLATFORM_LABELS: dict[PlatformName, str] = {
    "youtube": "YouTube",
    "vk": "VK Video",
    "rutube": "RuTube",
}

# Сначала берём самую лёгкую аудиодорожку, чтобы меньше качать; если её нет — любую.
_AUDIO_FORMAT = (
    "bestaudio[abr<=64]/bestaudio[ext=m4a]/bestaudio[ext=webm]/"
    "bestaudio[ext=mp3]/bestaudio[ext=ogg]/bestaudio"
)
_AUDIO_EXTENSIONS = {
    ".m4a",
    ".mp3",
    ".webm",
    ".ogg",
    ".wav",
    ".flac",
    ".mp4",
    ".mpeg",
    ".mpga",
}


class VideoServiceError(Exception):
    """Ошибка получения видео или конспекта с понятным пользователю текстом."""

    def __init__(self, message: str, status_code: int = 422) -> None:
        super().__init__(message)
        self.status_code = status_code


@dataclass(frozen=True)
class VideoSource:
    platform: PlatformName
    url: str


@dataclass(frozen=True)
class DownloadedVideo:
    title: str
    duration_seconds: float | None
    audio_path: Path
    filename: str


def detect_platform(raw_url: str) -> VideoSource:
    """Проверяет ссылку и определяет платформу; посторонние адреса отклоняются."""
    url = (raw_url or "").strip()
    if not url:
        raise VideoServiceError("Вставьте ссылку на видео YouTube, VK Video или RuTube.")
    if len(url) > 2048:
        raise VideoServiceError("Ссылка слишком длинная.")

    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise VideoServiceError(
            "Нужна полная ссылка вида https://… на YouTube, VK Video или RuTube."
        )
    if parsed.username or parsed.password:
        raise VideoServiceError("Ссылка содержит недопустимые данные.")
    host = (parsed.hostname or "").lower().rstrip(".")
    path = parsed.path or "/"

    if host in _YOUTUBE_HOSTS:
        if host in {"youtu.be", "www.youtu.be"}:
            valid = bool(re.match(r"^/[A-Za-z0-9_-]{6,}", path))
        elif path.startswith("/watch"):
            valid = bool(parse_qs(parsed.query).get("v"))
        else:
            valid = bool(
                re.match(r"^/(shorts|live|embed)/[A-Za-z0-9_-]{6,}", path)
            )
        if not valid:
            raise VideoServiceError(
                "Не похоже на ссылку на видео YouTube. Скопируйте адрес ролика."
            )
        return VideoSource(platform="youtube", url=url)

    if host in _VK_HOSTS:
        if not re.match(r"^/(video|clip|video_ext\.php)", path):
            raise VideoServiceError(
                "Не похоже на ссылку на видео VK Video. Скопируйте адрес ролика."
            )
        return VideoSource(platform="vk", url=url)

    if host in _RUTUBE_HOSTS:
        if not re.match(r"^/(video|live|shorts)/[^/]+", path):
            raise VideoServiceError(
                "Не похоже на ссылку на видео RuTube. Скопируйте адрес ролика."
            )
        return VideoSource(platform="rutube", url=url)

    raise VideoServiceError(
        "Поддерживаются ссылки только на YouTube, VK Video и RuTube."
    )


def _positive_float(value: object) -> float | None:
    if isinstance(value, (int, float)) and math.isfinite(value) and value > 0:
        return float(value)
    return None


def _target_bitrate_kbps(duration_seconds: float | None) -> int:
    """Подбирает битрейт mono-аудио, чтобы 25 МБ хватило на всю длительность."""
    if not duration_seconds or duration_seconds <= 0:
        return 32
    kbps = int(MAX_AUDIO_BYTES * 8 / 1000 / duration_seconds * 0.9)
    return max(MIN_AUDIO_BITRATE_KBPS, min(MAX_AUDIO_BITRATE_KBPS, kbps))


def _compress_audio(audio_path: Path, duration_seconds: float | None) -> Path:
    """Перекодирует аудио в mono m4a 16 кГц, чтобы уложиться в лимит ИИ-сервиса."""
    try:
        import imageio_ffmpeg
    except ImportError:
        logger.warning("imageio-ffmpeg не установлен — сжатие аудио пропущено")
        return audio_path

    output = audio_path.with_name("audio-compressed.m4a")
    command = [
        imageio_ffmpeg.get_ffmpeg_exe(),
        "-y",
        "-loglevel",
        "error",
        "-i",
        str(audio_path),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-b:a",
        f"{_target_bitrate_kbps(duration_seconds)}k",
        str(output),
    ]
    try:
        result = subprocess.run(
            command, capture_output=True, text=True, timeout=600
        )
    except (OSError, subprocess.SubprocessError) as exc:
        logger.warning("Не удалось запустить ffmpeg: %s", exc)
        return audio_path
    if result.returncode != 0 or not output.is_file() or output.stat().st_size == 0:
        logger.warning("ffmpeg не сжал аудио: %s", (result.stderr or "")[-500:])
        return audio_path
    return output


@contextmanager
def download_video_audio(source: VideoSource) -> Iterator[DownloadedVideo]:
    """Скачивает лучшую аудиодорожку ролика во временную папку (до 25 МБ)."""
    with tempfile.TemporaryDirectory(prefix="lessonlens-video-") as tmp:
        output_template = str(Path(tmp) / "audio.%(ext)s")
        options = {
            "format": _AUDIO_FORMAT,
            "outtmpl": output_template,
            "noplaylist": True,
            "quiet": True,
            "no_warnings": True,
            "socket_timeout": 30,
            "retries": 2,
            "fragment_retries": 2,
            "max_filesize": MAX_SOURCE_BYTES,
            "overwrites": True,
            "restrictfilenames": True,
            "cachedir": False,
        }

        try:
            with yt_dlp.YoutubeDL(options) as ydl:
                info = ydl.extract_info(source.url, download=True)
        except YoutubeDLError as exc:
            logger.warning("Не удалось скачать видео %s: %s", source.url, exc)
            message = str(exc).lower()
            if "max-filesize" in message or "max filesize" in message:
                raise VideoServiceError(
                    "Аудиодорожка видео больше 2 ГБ. Выберите ролик короче.",
                    status_code=413,
                ) from exc
            raise VideoServiceError(
                "Не удалось получить видео по ссылке. Проверьте, что ролик "
                "доступен без входа и ссылка ведёт на само видео.",
                status_code=422,
            ) from exc
        except OSError as exc:
            logger.warning("Ошибка сети при скачивании видео %s: %s", source.url, exc)
            raise VideoServiceError(
                "Не удалось скачать видео из-за сетевой ошибки. Повторите попытку позже.",
                status_code=502,
            ) from exc

        data = info if isinstance(info, dict) else {}
        duration_seconds = _positive_float(data.get("duration"))

        files = [
            path
            for path in Path(tmp).iterdir()
            if path.is_file()
            and not path.name.endswith((".part", ".ytdl"))
            and path.stat().st_size > 0
        ]
        if not files:
            raise VideoServiceError(
                "Не удалось скачать аудиодорожку видео. Возможно, ролик закрыт "
                "или слишком большой (лимит — 25 МБ).",
                status_code=422,
            )

        audio_path = max(files, key=lambda path: path.stat().st_size)
        if audio_path.stat().st_size > MAX_AUDIO_BYTES:
            audio_path = _compress_audio(audio_path, duration_seconds)
        if audio_path.stat().st_size > MAX_AUDIO_BYTES:
            raise VideoServiceError(
                "Аудио не удалось сжать до 25 МБ. Выберите ролик короче.",
                status_code=413,
            )
        if audio_path.suffix.lower() not in _AUDIO_EXTENSIONS:
            raise VideoServiceError(
                "Формат аудиодорожки этого видео не поддерживается. Попробуйте другой ролик.",
                status_code=422,
            )

        title = " ".join(str(data.get("title") or "").split()) or "Видео"
        yield DownloadedVideo(
            title=title,
            duration_seconds=duration_seconds,
            audio_path=audio_path,
            filename=audio_path.name,
        )


def build_demo_video_summary(source: VideoSource) -> VideoSummaryResponse:
    """Правдоподобный конспект без доступа к видео и Groq (демо-режим)."""
    return VideoSummaryResponse(
        platform=source.platform,
        source_url=source.url,
        title="Учебное занятие: циклы в программировании",
        duration_seconds=240,
        summary=(
            "Разбор темы циклов в программировании на примере рисования фигур роботом. "
            "Педагог объясняет, зачем нужен цикл, сравнивает for и while и предлагает "
            "обучающимся собрать блоки у доски. В конце занятия дано домашнее задание, "
            "но итоги и рефлексия не подведены."
        ),
        key_points=[
            "Цикл нужен, чтобы повторять один и тот же блок команд без дублирования кода.",
            "Цикл for помогает повторить действие заданное число раз.",
            "Цикл while выполняется, пока условие остаётся истинным.",
            "В занятии есть практика у доски и домашнее задание, но не хватает этапа подведения итогов.",
        ],
        chapters=[
            VideoChapter(
                start_seconds=0,
                title="Вступление и тема занятия",
                summary="Приветствие, знакомство с задачей и тема повторения действий в программе.",
            ),
            VideoChapter(
                start_seconds=38,
                title="Что такое цикл",
                summary="Определение цикла и объяснение, как он сокращает длинную программу.",
            ),
            VideoChapter(
                start_seconds=82,
                title="Пример с роботом и цикл for",
                summary="Практическая задача с квадратом и повторение команд заданное число раз.",
            ),
            VideoChapter(
                start_seconds=137,
                title="Циклы for и while",
                summary="Сравнение циклов и разбор условия продолжения работы while.",
            ),
            VideoChapter(
                start_seconds=190,
                title="Домашнее задание и завершение",
                summary="Задание нарисовать треугольник с помощью цикла и прощание с группой.",
            ),
        ],
        is_demo=True,
    )


def summarize_video_url(raw_url: str) -> VideoSummaryResponse:
    """Возвращает конспект видео с таймкодами; без ключей ИИ — демо-конспект."""
    source = detect_platform(raw_url)
    if not has_ai_api_key():
        return build_demo_video_summary(source)

    with download_video_audio(source) as video:
        transcription = transcribe_audio(video.audio_path, video.filename)
        duration = video.duration_seconds or transcription.duration_seconds
        content = summarize_video_transcript(
            transcription.text,
            duration,
            transcription.segments,
        )

    return VideoSummaryResponse(
        platform=source.platform,
        source_url=source.url,
        title=video.title,
        duration_seconds=int(round(duration)) if duration and duration > 0 else None,
        summary=content.summary,
        key_points=content.key_points,
        chapters=content.chapters,
        is_demo=False,
    )
