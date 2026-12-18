"""LessonLens API: загрузка аудио, анализ занятия, история и раздача фронтенда."""

import logging
import re
import sqlite3
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, Path as PathParam, Request, UploadFile
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"
load_dotenv(BASE_DIR / ".env")

from backend import database  # noqa: E402
from backend.ai_service import (  # noqa: E402
    AIServiceError,
    analyze_transcript,
    has_ai_api_key,
    transcribe_audio,
)
from backend.demo_service import (  # noqa: E402
    build_demo_analysis,
    build_demo_transcription,
)
from backend.schemas import (  # noqa: E402
    HistoryItem,
    ReportResponse,
    VideoSummaryRequest,
    VideoSummaryResponse,
)
from backend.video_service import (  # noqa: E402
    VideoServiceError,
    summarize_video_url,
)

logger = logging.getLogger(__name__)

ALLOWED_AUDIO_EXTENSIONS = {".mp3", ".wav", ".ogg", ".m4a", ".webm"}
MAX_AUDIO_BYTES = 25 * 1024 * 1024
UPLOAD_CHUNK_SIZE = 1024 * 1024
MAX_TEACHER_NAME_LENGTH = 120


@asynccontextmanager
async def lifespan(_: FastAPI):
    database.init_db()
    yield


app = FastAPI(
    title="LessonLens API",
    description="ИИ-помощник для анализа учебных занятий педагогов ЦЦОД «IT-Куб».",
    version="0.1.0",
    lifespan=lifespan,
)


@app.exception_handler(sqlite3.Error)
def handle_database_error(_: Request, exc: sqlite3.Error) -> JSONResponse:
    logger.error("Ошибка базы данных", exc_info=exc)
    return JSONResponse(
        status_code=500,
        content={"detail": "Ошибка базы данных. Попробуйте позже."},
    )


def _safe_filename(raw_name: str | None) -> str:
    name = (raw_name or "").replace("\\", "/").rsplit("/", 1)[-1]
    name = re.sub(r"[\x00-\x1f\x7f]", "", name).strip()
    if not name:
        return "audio"
    if len(name) <= 255:
        return name
    suffix = Path(name).suffix
    return f"{name[: 255 - len(suffix)]}{suffix}"


def _save_upload(upload: UploadFile, suffix: str) -> Path:
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=suffix)
    tmp_path = Path(tmp.name)
    size = 0
    try:
        while chunk := upload.file.read(UPLOAD_CHUNK_SIZE):
            size += len(chunk)
            if size > MAX_AUDIO_BYTES:
                raise HTTPException(
                    status_code=413,
                    detail="Файл слишком большой. Максимальный размер аудио — 25 МБ.",
                )
            tmp.write(chunk)
    except BaseException:
        tmp.close()
        tmp_path.unlink(missing_ok=True)
        raise
    else:
        tmp.close()

    if size == 0:
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(
            status_code=400,
            detail="Файл пустой. Загрузите аудиозапись занятия.",
        )
    return tmp_path


@app.post(
    "/api/analyze",
    response_model=ReportResponse,
    status_code=201,
    summary="Проанализировать аудиозапись учебного занятия",
)
def analyze_lesson(
    file: Annotated[
        UploadFile,
        File(description="Аудиофайл занятия: .mp3, .wav, .ogg, .m4a или .webm"),
    ],
    teacher_name: Annotated[
        str | None,
        Form(description="Имя педагога (необязательно)"),
    ] = None,
) -> ReportResponse:
    normalized_name = (teacher_name or "").strip() or None
    if normalized_name and len(normalized_name) > MAX_TEACHER_NAME_LENGTH:
        raise HTTPException(
            status_code=422,
            detail=(
                "Имя педагога не должно превышать "
                f"{MAX_TEACHER_NAME_LENGTH} символов."
            ),
        )

    filename = _safe_filename(file.filename)
    extension = Path(filename).suffix.lower()
    if extension not in ALLOWED_AUDIO_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=(
                "Неподдерживаемый формат файла. "
                "Допустимы: .mp3, .wav, .ogg, .m4a, .webm."
            ),
        )

    tmp_path: Path | None = None
    try:
        tmp_path = _save_upload(file, extension)
        if has_ai_api_key():
            transcription = transcribe_audio(tmp_path, filename)
            analysis = analyze_transcript(
                transcription.text, transcription.duration_seconds
            )
        else:
            transcription = build_demo_transcription()
            analysis = build_demo_analysis()
        return database.save_report(
            filename=filename,
            teacher_name=normalized_name,
            analysis=analysis,
            transcript=transcription.text,
        )
    except AIServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


@app.post(
    "/api/video-summary",
    response_model=VideoSummaryResponse,
    summary="Построить конспект видео с таймкодами по ссылке",
)
def create_video_summary(payload: VideoSummaryRequest) -> VideoSummaryResponse:
    try:
        return summarize_video_url(payload.url)
    except (VideoServiceError, AIServiceError) as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


@app.get(
    "/api/history",
    response_model=list[HistoryItem],
    summary="Список сохранённых разборов занятий",
)
def get_history() -> list[HistoryItem]:
    return database.list_reports()


@app.get(
    "/api/report/{report_id}",
    response_model=ReportResponse,
    summary="Полный отчёт и транскрипт по идентификатору",
)
def get_report_by_id(
    report_id: Annotated[int, PathParam(gt=0, description="Идентификатор отчёта")],
) -> ReportResponse:
    report = database.get_report(report_id)
    if report is None:
        raise HTTPException(status_code=404, detail="Отчёт не найден.")
    return report


if FRONTEND_DIR.is_dir():
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
else:
    logger.warning("Папка frontend не найдена: %s. Статика не подключена.", FRONTEND_DIR)
