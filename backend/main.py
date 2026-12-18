"""LessonLens API: вход в кабинеты, загрузка аудио, анализ, история и статика."""

import logging
import re
import sqlite3
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from dotenv import load_dotenv
from fastapi import (
    Depends,
    FastAPI,
    File,
    Form,
    HTTPException,
    Path as PathParam,
    Request,
    Response,
    UploadFile,
)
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
    LoginRequest,
    ReportResponse,
    TeacherInsights,
    TeacherSummary,
    UserInfo,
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
SESSION_COOKIE = "lessonlens_session"
SESSION_MAX_AGE_SECONDS = database.SESSION_TTL_DAYS * 24 * 60 * 60


@asynccontextmanager
async def lifespan(_: FastAPI):
    database.init_db()
    yield


app = FastAPI(
    title="LessonLens API",
    description="ИИ-помощник для анализа учебных занятий педагогов ЦЦОД «IT-Куб».",
    version="0.2.0",
    lifespan=lifespan,
)


@app.exception_handler(sqlite3.Error)
def handle_database_error(_: Request, exc: sqlite3.Error) -> JSONResponse:
    logger.error("Ошибка базы данных", exc_info=exc)
    return JSONResponse(
        status_code=500,
        content={"detail": "Ошибка базы данных. Попробуйте позже."},
    )


# ---------- Доступ ----------


def current_user(request: Request) -> UserInfo:
    user = database.get_session_user(request.cookies.get(SESSION_COOKIE))
    if user is None:
        raise HTTPException(status_code=401, detail="Войдите в личный кабинет.")
    return user


def require_methodist(user: Annotated[UserInfo, Depends(current_user)]) -> UserInfo:
    if user.role != "methodist":
        raise HTTPException(status_code=403, detail="Доступно только методисту.")
    return user


@app.post("/api/auth/login", response_model=UserInfo, summary="Вход в личный кабинет")
def login(payload: LoginRequest, response: Response) -> UserInfo:
    user = database.authenticate(payload.login, payload.password)
    if user is None:
        raise HTTPException(status_code=401, detail="Неверный логин или пароль.")
    response.set_cookie(
        SESSION_COOKIE,
        database.create_session(user.id),
        max_age=SESSION_MAX_AGE_SECONDS,
        httponly=True,
        samesite="lax",
        path="/",
    )
    return user


@app.post("/api/auth/logout", summary="Выход из личного кабинета")
def logout(request: Request, response: Response) -> dict[str, bool]:
    database.delete_session(request.cookies.get(SESSION_COOKIE))
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"ok": True}


@app.get("/api/auth/me", response_model=UserInfo, summary="Текущий пользователь")
def me(user: Annotated[UserInfo, Depends(current_user)]) -> UserInfo:
    return user


@app.get(
    "/api/teachers",
    response_model=list[TeacherSummary],
    summary="Педагоги с количеством уроков и средним баллом (методист)",
)
def get_teachers(
    _: Annotated[UserInfo, Depends(require_methodist)],
) -> list[TeacherSummary]:
    return database.list_teachers()


@app.get(
    "/api/insights",
    response_model=TeacherInsights,
    summary="Показатели, проблемы, динамика и рекомендации педагога",
)
def get_insights(
    user: Annotated[UserInfo, Depends(current_user)],
    teacher_id: int | None = None,
) -> TeacherInsights:
    if user.role == "teacher":
        target_id = user.id
    else:
        if teacher_id is None:
            raise HTTPException(status_code=422, detail="Укажите педагога.")
        if database.get_teacher(teacher_id) is None:
            raise HTTPException(status_code=404, detail="Педагог не найден.")
        target_id = teacher_id
    return database.teacher_insights(target_id)


# ---------- Анализ занятия ----------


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
    user: Annotated[UserInfo, Depends(current_user)],
    teacher_id: Annotated[
        int | None, Form(description="Педагог (обязателен для методиста)")
    ] = None,
) -> ReportResponse:
    if user.role == "teacher":
        report_teacher_id: int | None = user.id
        teacher_name: str | None = user.full_name
    else:
        if teacher_id is None:
            raise HTTPException(status_code=422, detail="Выберите педагога для разбора.")
        teacher = database.get_teacher(teacher_id)
        if teacher is None:
            raise HTTPException(status_code=404, detail="Педагог не найден.")
        report_teacher_id = teacher.id
        teacher_name = teacher.full_name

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
            teacher_id=report_teacher_id,
            teacher_name=teacher_name,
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
def create_video_summary(
    payload: VideoSummaryRequest,
    _: Annotated[UserInfo, Depends(current_user)],
) -> VideoSummaryResponse:
    try:
        return summarize_video_url(payload.url)
    except (VideoServiceError, AIServiceError) as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


@app.get(
    "/api/history",
    response_model=list[HistoryItem],
    summary="Сохранённые разборы: педагог видит свои, методист — все",
)
def get_history(
    user: Annotated[UserInfo, Depends(current_user)],
    teacher_id: int | None = None,
) -> list[HistoryItem]:
    if user.role == "teacher":
        return database.list_reports(teacher_id=user.id)
    if teacher_id is not None and database.get_teacher(teacher_id) is None:
        raise HTTPException(status_code=404, detail="Педагог не найден.")
    return database.list_reports(teacher_id=teacher_id)


@app.get(
    "/api/report/{report_id}",
    response_model=ReportResponse,
    summary="Полный отчёт и транскрипт по идентификатору",
)
def get_report_by_id(
    report_id: Annotated[int, PathParam(gt=0, description="Идентификатор отчёта")],
    user: Annotated[UserInfo, Depends(current_user)],
) -> ReportResponse:
    report = database.get_report(report_id)
    if report is None or (user.role == "teacher" and report.teacher_id != user.id):
        raise HTTPException(status_code=404, detail="Отчёт не найден.")
    return report


if FRONTEND_DIR.is_dir():
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
else:
    logger.warning("Папка frontend не найдена: %s. Статика не подключена.", FRONTEND_DIR)
