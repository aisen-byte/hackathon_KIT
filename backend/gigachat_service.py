"""GigaChat API: распознавание речи по аудио и JSON-ответы LLM."""

from __future__ import annotations

import logging
import os
import threading
import time
import uuid
from pathlib import Path

import httpx
from pydantic import BaseModel

from backend.ai_service import AIServiceError

logger = logging.getLogger(__name__)

DEFAULT_MODEL = "GigaChat-3-Ultra"
_OAUTH_URL = "https://ngw.devices.sberbank.ru:9443/api/v2/oauth"
_API_URL = "https://api.giga.chat/v1"
_CA_BUNDLE = Path(__file__).resolve().parent / "certs" / "russian_trusted_bundle.pem"
_TOKEN_TTL_SECONDS = 25 * 60

_MIME_TYPES = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".m4a": "audio/mp4",
    ".webm": "audio/webm",
    ".mp4": "video/mp4",
}

_token_lock = threading.Lock()
_token: tuple[str, float] | None = None


class AudioSegment(BaseModel):
    start: float
    end: float
    text: str


class AudioTranscript(BaseModel):
    transcript: str
    duration_seconds: float
    segments: list[AudioSegment]


def get_credentials() -> str:
    value = os.getenv("GIGACHAT_CREDENTIALS", "").strip()
    if value in {"your_gigachat_key", "gsk_your_key_here"}:
        return ""
    return value


def has_credentials() -> bool:
    return bool(get_credentials())


def _verify() -> str | bool:
    override = os.getenv("GIGACHAT_CA_BUNDLE", "").strip()
    if override:
        return override
    return str(_CA_BUNDLE) if _CA_BUNDLE.is_file() else True


def _get_token() -> str:
    global _token
    with _token_lock:
        if _token and time.monotonic() < _token[1]:
            return _token[0]
        credentials = get_credentials()
        if not credentials:
            raise AIServiceError(
                "GIGACHAT_CREDENTIALS не задан. Укажите ключ GigaChat в файле .env.",
                status_code=503,
            )
        try:
            response = httpx.post(
                _OAUTH_URL,
                headers={
                    "Authorization": f"Basic {credentials}",
                    "RqUID": str(uuid.uuid4()),
                    "Content-Type": "application/x-www-form-urlencoded",
                    "Accept": "application/json",
                },
                data={"scope": os.getenv("GIGACHAT_SCOPE", "GIGACHAT_API_PERS")},
                timeout=30.0,
                verify=_verify(),
            )
        except httpx.TimeoutException as exc:
            raise AIServiceError(
                "GigaChat не ответил вовремя. Повторите попытку позже.",
                status_code=504,
            ) from exc
        except httpx.HTTPError as exc:
            raise AIServiceError(
                "Не удалось подключиться к GigaChat. Проверьте интернет-соединение.",
                status_code=502,
            ) from exc
        if response.status_code != 200:
            logger.warning("GigaChat OAuth вернул код %s", response.status_code)
            raise AIServiceError(
                "GigaChat отклонил ключ авторизации. "
                "Проверьте GIGACHAT_CREDENTIALS в файле .env.",
                status_code=503,
            )
        try:
            token = response.json().get("access_token")
        except (ValueError, AttributeError):
            token = None
        if not isinstance(token, str) or not token:
            raise AIServiceError(
                "GigaChat не выдал токен доступа. Повторите попытку позже."
            )
        _token = (token, time.monotonic() + _TOKEN_TTL_SECONDS)
        return token


def _invalidate_token() -> None:
    global _token
    with _token_lock:
        _token = None


def _raise_for_status(response: httpx.Response, stage: str) -> None:
    if response.status_code == 200:
        return
    logger.warning(
        "GigaChat вернул код %s на этапе %s", response.status_code, stage
    )
    if response.status_code == 401:
        raise AIServiceError(
            "GigaChat отклонил ключ авторизации. "
            "Проверьте GIGACHAT_CREDENTIALS в файле .env.",
            status_code=503,
        )
    if response.status_code == 429:
        raise AIServiceError(
            "GigaChat временно ограничил частоту запросов. "
            "Повторите попытку через минуту.",
            status_code=503,
        )
    if response.status_code == 413:
        raise AIServiceError(
            "Аудиофайл слишком большой для GigaChat. Максимальный размер — 25 МБ.",
            status_code=413,
        )
    if response.status_code == 400 and stage == "transcription":
        raise AIServiceError(
            "Не удалось распознать аудио: файл повреждён или его формат "
            "не поддерживается.",
            status_code=400,
        )
    if response.status_code == 400 and stage == "analysis":
        raise AIServiceError(
            "ИИ-модель отклонила запрос: возможно, транскрипт слишком длинный "
            "или модель недоступна.",
            status_code=502,
        )
    raise AIServiceError(
        f"Сервис GigaChat вернул ошибку (код {response.status_code}). "
        "Повторите попытку позже.",
        status_code=502,
    )


def _chat(
    messages: list[dict[str, object]],
    schema: dict[str, object],
    *,
    model: str | None = None,
    max_tokens: int = 4096,
    stage: str = "analysis",
) -> str:
    payload = {
        "model": model or os.getenv("GIGACHAT_MODEL", DEFAULT_MODEL),
        "messages": messages,
        "response_format": {
            "type": "json_schema",
            "schema": schema,
            "strict": True,
        },
        "temperature": 0.2,
        "max_tokens": max_tokens,
    }
    try:
        with httpx.Client(timeout=300.0, verify=_verify()) as client:
            response = None
            for attempt in range(2):
                response = client.post(
                    f"{_API_URL}/chat/completions",
                    headers={
                        "Authorization": f"Bearer {_get_token()}",
                        "Accept": "application/json",
                    },
                    json=payload,
                )
                if response.status_code == 401 and attempt == 0:
                    _invalidate_token()
                    continue
                break
    except httpx.TimeoutException as exc:
        raise AIServiceError(
            "GigaChat не ответил вовремя. Повторите попытку позже.",
            status_code=504,
        ) from exc
    except httpx.HTTPError as exc:
        logger.warning("Сетевая ошибка GigaChat: %s", exc)
        raise AIServiceError(
            "Не удалось подключиться к GigaChat. Проверьте интернет-соединение.",
            status_code=502,
        ) from exc

    if response is None:
        raise AIServiceError(
            "Сервис GigaChat временно недоступен. Повторите попытку позже."
        )
    _raise_for_status(response, stage)
    try:
        choices = response.json().get("choices") or []
        content = choices[0]["message"]["content"] if choices else ""
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise AIServiceError("GigaChat вернул неожиданный ответ. Повторите попытку позже.") from exc
    if not isinstance(content, str) or not content.strip():
        raise AIServiceError(
            "ИИ-модель вернула пустой ответ. Повторите попытку позже."
        )
    return content


def chat_json(
    messages: list[dict[str, object]],
    schema: dict[str, object],
    *,
    model: str | None = None,
    max_tokens: int = 4096,
) -> str:
    return _chat(messages, schema, model=model, max_tokens=max_tokens)


def _delete_file(client: httpx.Client, headers: dict[str, str], file_id: str) -> None:
    try:
        client.post(f"{_API_URL}/files/{file_id}/delete", headers=headers)
    except httpx.HTTPError:
        logger.warning("Не удалось удалить аудиофайл %s из GigaChat", file_id)


def transcribe_audio(audio_path: Path, filename: str) -> AudioTranscript:
    """Загружает аудио в GigaChat и возвращает транскрипт, длительность и сегменты."""
    mime = _MIME_TYPES.get(audio_path.suffix.lower(), "application/octet-stream")
    try:
        with httpx.Client(timeout=300.0, verify=_verify()) as client:
            headers = {
                "Authorization": f"Bearer {_get_token()}",
                "Accept": "application/json",
            }
            with audio_path.open("rb") as handle:
                uploaded = client.post(
                    f"{_API_URL}/files",
                    headers=headers,
                    files={"file": (filename, handle, mime)},
                    data={"purpose": "general"},
                )
            _raise_for_status(uploaded, "transcription")
            try:
                file_id = uploaded.json().get("id")
            except (ValueError, AttributeError):
                file_id = None
            if not isinstance(file_id, str) or not file_id:
                raise AIServiceError(
                    "GigaChat не принял аудиофайл. Повторите попытку позже."
                )
            try:
                content = _chat(
                    [
                        {
                            "role": "user",
                            "content": (
                                "Распознай речь из аудиофайла. Верни дословный "
                                "транскрипт на русском языке, длительность аудио "
                                "в секундах и сегменты с таймкодами начала и конца "
                                "каждой фразы."
                            ),
                            "attachments": [file_id],
                        }
                    ],
                    AudioTranscript.model_json_schema(),
                    max_tokens=8192,
                    stage="transcription",
                )
            finally:
                _delete_file(client, headers, file_id)
    except httpx.TimeoutException as exc:
        raise AIServiceError(
            "GigaChat не ответил вовремя. Повторите попытку позже.",
            status_code=504,
        ) from exc
    except httpx.HTTPError as exc:
        logger.warning("Сетевая ошибка GigaChat: %s", exc)
        raise AIServiceError(
            "Не удалось подключиться к GigaChat. Проверьте интернет-соединение.",
            status_code=502,
        ) from exc
    except OSError as exc:
        raise AIServiceError(
            "Не удалось прочитать аудиофайл.", status_code=400
        ) from exc

    try:
        return AudioTranscript.model_validate_json(content)
    except ValueError as exc:
        raise AIServiceError(
            "GigaChat вернул расшифровку в неверном формате. Повторите попытку позже."
        ) from exc
