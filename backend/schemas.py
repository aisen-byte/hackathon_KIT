"""Pydantic-модели LessonLens: строгая схема ответа ИИ и контракты API."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, computed_field

StageStatus = Literal["passed", "partial", "failed"]
TempoRating = Literal["медленный", "нормальный", "быстрый"]
Role = Literal["teacher", "methodist"]

STAGE_KEYS = (
    "greeting",
    "goal_setting",
    "explanation",
    "qa_interaction",
    "summary_wrapup",
)
STAGE_WEIGHTS = {"passed": 2, "partial": 1, "failed": 0}


class AIServiceError(Exception):
    """Ошибка обращения к ИИ с понятным пользователю сообщением и HTTP-статусом."""

    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ChecklistStage(StrictModel):
    status: StageStatus = Field(
        description=(
            "passed — этап проведён полноценно; partial — формально или неубедительно; "
            "failed — этап отсутствует."
        )
    )
    comment: str = Field(
        min_length=1,
        description="Краткое обоснование оценки этапа (1–2 предложения).",
    )
    quote: str = Field(
        description=(
            "Точная дословная цитата из транскрипта, подтверждающая оценку. "
            "Пустая строка, если этап отсутствует (status=failed)."
        )
    )


class Checklist(StrictModel):
    greeting: ChecklistStage = Field(
        description="Приветствие педагога и установление контакта с группой."
    )
    goal_setting: ChecklistStage = Field(
        description="Постановка цели и задач занятия, мотивация обучающихся."
    )
    explanation: ChecklistStage = Field(
        description="Объяснение нового материала, логика и доступность изложения."
    )
    qa_interaction: ChecklistStage = Field(
        description="Вопросы обучающимся, организация диалога и обратная связь."
    )
    summary_wrapup: ChecklistStage = Field(
        description="Подведение итогов, рефлексия, завершение занятия."
    )


class Tempo(StrictModel):
    words_per_minute: int = Field(
        ge=0, le=600, description="Темп речи в словах в минуту."
    )
    rating: TempoRating = Field(
        description="медленный (<100), нормальный (100–140), быстрый (>140)."
    )


class FillerWord(StrictModel):
    word: str = Field(
        min_length=1, description="Слово-паразит или речевой штамп."
    )
    count: int = Field(ge=1, description="Сколько раз встретилось в транскрипте.")
    quotes: list[str] = Field(
        min_length=1,
        description="1–3 точные дословные цитаты из транскрипта с этим словом.",
    )


class SpeechMetrics(StrictModel):
    tempo: Tempo
    filler_words: list[FillerWord] = Field(
        description="Слова-паразиты. Пустой список, если их нет."
    )
    speech_issues: list[str] = Field(
        description=(
            "Речевые недочёты: нечёткая дикция, бедность речи, повторы, "
            "нарушения логики изложения и т. п. Пустой список, если недочётов нет."
        )
    )


class TeacherView(StrictModel):
    strengths: list[str] = Field(
        min_length=1,
        description="Что получилось хорошо: 2–4 конкретных пункта с опорой на занятие.",
    )
    recommendations: list[str] = Field(
        min_length=1,
        description="Над чем поработать: 2–4 конкретные выполнимые рекомендации.",
    )


class MethodistView(StrictModel):
    methodology_compliance: str = Field(
        min_length=1,
        description=(
            "Насколько занятие соответствует методике: структура, этапы, "
            "достижение цели."
        ),
    )
    weak_points: list[str] = Field(
        min_length=1, description="Слабые места занятия: 2–4 пункта."
    )
    problem_quotes: list[str] = Field(
        description=(
            "Точные дословные цитаты-проблемы из транскрипта. "
            "Пустой список, если их нет."
        )
    )
    engagement_assessment: str = Field(
        min_length=1,
        description=(
            "Оценка вовлечённости обучающихся с опорой на признаки из транскрипта."
        ),
    )


class LessonAnalysis(StrictModel):
    overall_score: int = Field(
        ge=1, le=10, description="Общая оценка занятия по шкале от 1 до 10."
    )
    topic: str = Field(
        min_length=1,
        max_length=200,
        description="Тема занятия, определённая по содержанию транскрипта.",
    )
    speech_metrics: SpeechMetrics
    checklist: Checklist
    teacher_view: TeacherView
    methodist_view: MethodistView


class ReportResponse(LessonAnalysis):
    id: int
    created_at: datetime
    filename: str
    teacher_id: int | None = None
    teacher_name: str | None
    transcript: str

    @computed_field
    @property
    def checklist_score(self) -> int:
        """Дополнительная оценка 0–10 по чек-листу: passed=2, partial=1, failed=0."""
        return sum(
            STAGE_WEIGHTS[getattr(self.checklist, key).status] for key in STAGE_KEYS
        )


class HistoryItem(BaseModel):
    id: int
    created_at: datetime
    teacher_id: int | None = None
    teacher_name: str | None
    topic: str
    score: int = Field(ge=1, le=10)


class UserInfo(BaseModel):
    id: int
    login: str
    full_name: str
    role: Role


class LoginRequest(BaseModel):
    login: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=200)


class TeacherSummary(BaseModel):
    id: int
    login: str
    full_name: str
    lesson_count: int
    average_score: float | None
    last_lesson_at: datetime | None


class StageStat(BaseModel):
    stage: str
    passed: int
    partial: int
    failed: int


class FillerStat(BaseModel):
    word: str
    count: int


class PeriodStats(BaseModel):
    lessons: int
    average_score: float | None


class PeriodComparison(BaseModel):
    current: PeriodStats
    previous: PeriodStats
    delta: float | None


class InsightLesson(BaseModel):
    created_at: datetime
    score: int


class TeacherInsights(BaseModel):
    lesson_count: int
    average_score: float | None
    average_checklist_score: float | None
    stages: list[StageStat]
    filler_words: list[FillerStat]
    speech_issues: list[str]
    weak_points: list[str]
    recommendations: list[str]
    comparison: PeriodComparison
    trend: list[InsightLesson]


PlatformName = Literal["youtube", "vk", "rutube"]


class VideoChapter(StrictModel):
    start_seconds: int = Field(ge=0)
    title: str = Field(min_length=1, max_length=200)
    summary: str = Field(min_length=1, max_length=1200)


class VideoSummaryContent(StrictModel):
    summary: str = Field(min_length=1, max_length=3000)
    key_points: list[str] = Field(min_length=1, max_length=12)
    chapters: list[VideoChapter] = Field(min_length=1, max_length=12)


class VideoSummaryRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2048)


class VideoSummaryResponse(BaseModel):
    platform: PlatformName
    source_url: str
    title: str
    duration_seconds: int | None = None
    summary: str
    key_points: list[str]
    chapters: list[VideoChapter]
    is_demo: bool = False
