"""SQLite: пользователи, сессии, отчёты и агрегаты для личных кабинетов."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

from backend.schemas import (
    STAGE_KEYS,
    STAGE_WEIGHTS,
    FillerStat,
    HistoryItem,
    InsightLesson,
    LessonAnalysis,
    PeriodComparison,
    PeriodStats,
    ReportResponse,
    StageStat,
    TeacherInsights,
    TeacherSummary,
    UserInfo,
)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATABASE_URL = "sqlite:///./lessons.db"
SQLITE_PREFIX = "sqlite:///"
SESSION_TTL_DAYS = 7
_INSIGHT_LIST_LIMIT = 8

# Демо-доступы создаются только в пустой базе (см. README).
_DEMO_USERS = (
    ("methodist", "methodist123", "Мария Соколова", "methodist"),
    ("teacher", "teacher123", "Анна Иванова", "teacher"),
    ("petrov", "petrov123", "Пётр Петров", "teacher"),
)


def _database_path() -> str:
    """Преобразует DATABASE_URL вида sqlite:///./lessons.db в путь к файлу."""
    url = os.getenv("DATABASE_URL", DEFAULT_DATABASE_URL).strip()
    if not url.startswith(SQLITE_PREFIX):
        raise RuntimeError(
            "Поддерживается только SQLite: укажите DATABASE_URL=sqlite:///./lessons.db"
        )

    raw_path = url[len(SQLITE_PREFIX) :]
    if not raw_path or raw_path == ":memory:":
        raise RuntimeError(
            "Укажите файл базы данных в DATABASE_URL, например sqlite:///./lessons.db"
        )

    path = Path(raw_path)
    if not path.is_absolute():
        path = PROJECT_ROOT / path
    path.parent.mkdir(parents=True, exist_ok=True)
    return str(path)


@contextmanager
def _connection() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(_database_path(), timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
    finally:
        conn.close()


def _now_iso() -> str:
    return (
        datetime.now(timezone.utc)
        .isoformat(timespec="seconds")
        .replace("+00:00", "Z")
    )


def _session_cutoff_iso() -> str:
    return (
        (datetime.now(timezone.utc) - timedelta(days=SESSION_TTL_DAYS))
        .isoformat(timespec="seconds")
        .replace("+00:00", "Z")
    )


def _parse_datetime(value: str | datetime) -> datetime:
    if isinstance(value, datetime):
        parsed = value
    else:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 120_000)
    return f"{salt.hex()}${digest.hex()}"


def _verify_password(password: str, stored: str) -> bool:
    try:
        salt_hex, digest_hex = stored.split("$", 1)
        salt = bytes.fromhex(salt_hex)
    except ValueError:
        return False
    candidate = _hash_password(password, salt).split("$", 1)[1]
    return hmac.compare_digest(candidate, digest_hex)


def _user_info(row: sqlite3.Row) -> UserInfo:
    return UserInfo(
        id=row["id"],
        login=row["login"],
        full_name=row["full_name"],
        role=row["role"],
    )


def init_db() -> None:
    with _connection() as conn, conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                login TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                full_name TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('teacher', 'methodist')),
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS reports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at TEXT NOT NULL,
                filename TEXT NOT NULL,
                teacher_id INTEGER,
                teacher_name TEXT,
                score INTEGER NOT NULL CHECK (score BETWEEN 1 AND 10),
                report_json TEXT NOT NULL
            )
            """
        )
        columns = {
            row["name"] for row in conn.execute("PRAGMA table_info(reports)").fetchall()
        }
        if "teacher_id" not in columns:
            conn.execute("ALTER TABLE reports ADD COLUMN teacher_id INTEGER")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_reports_created_at ON reports (created_at DESC)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_reports_teacher ON reports (teacher_id, id DESC)"
        )
        conn.execute("DELETE FROM sessions WHERE created_at < ?", (_session_cutoff_iso(),))

        if conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
            created_at = _now_iso()
            conn.executemany(
                """
                INSERT INTO users (login, password_hash, full_name, role, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                [
                    (login, _hash_password(password), name, role, created_at)
                    for login, password, name, role in _DEMO_USERS
                ],
            )


# ---------- Пользователи и сессии ----------


def authenticate(login: str, password: str) -> UserInfo | None:
    normalized = (login or "").strip().lower()
    if not normalized:
        return None
    with _connection() as conn:
        row = conn.execute(
            """
            SELECT id, login, full_name, role, password_hash
            FROM users
            WHERE login = ? COLLATE NOCASE
            """,
            (normalized,),
        ).fetchone()
    if row is None or not _verify_password(password, row["password_hash"]):
        return None
    return _user_info(row)


def create_session(user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    with _connection() as conn, conn:
        conn.execute(
            "INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)",
            (token, user_id, _now_iso()),
        )
    return token


def get_session_user(token: str | None) -> UserInfo | None:
    if not token:
        return None
    with _connection() as conn:
        row = conn.execute(
            """
            SELECT u.id, u.login, u.full_name, u.role
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token = ? AND s.created_at >= ?
            """,
            (token, _session_cutoff_iso()),
        ).fetchone()
    return _user_info(row) if row is not None else None


def delete_session(token: str | None) -> None:
    if not token:
        return
    with _connection() as conn, conn:
        conn.execute("DELETE FROM sessions WHERE token = ?", (token,))


def get_teacher(teacher_id: int) -> UserInfo | None:
    with _connection() as conn:
        row = conn.execute(
            "SELECT id, login, full_name, role FROM users WHERE id = ? AND role = 'teacher'",
            (teacher_id,),
        ).fetchone()
    return _user_info(row) if row is not None else None


def list_teachers() -> list[TeacherSummary]:
    with _connection() as conn:
        rows = conn.execute(
            """
            SELECT
                u.id,
                u.login,
                u.full_name,
                COUNT(r.id) AS lesson_count,
                AVG(r.score) AS average_score,
                MAX(r.created_at) AS last_lesson_at
            FROM users u
            LEFT JOIN reports r ON r.teacher_id = u.id
            WHERE u.role = 'teacher'
            GROUP BY u.id
            ORDER BY u.full_name
            """
        ).fetchall()
    return [
        TeacherSummary(
            id=row["id"],
            login=row["login"],
            full_name=row["full_name"],
            lesson_count=int(row["lesson_count"] or 0),
            average_score=(
                round(float(row["average_score"]), 1)
                if row["average_score"] is not None
                else None
            ),
            last_lesson_at=row["last_lesson_at"],
        )
        for row in rows
    ]


# ---------- Отчёты ----------


def save_report(
    *,
    filename: str,
    teacher_id: int | None,
    teacher_name: str | None,
    analysis: LessonAnalysis,
    transcript: str,
) -> ReportResponse:
    created_at = _now_iso()
    payload = analysis.model_dump(mode="json")
    payload["transcript"] = transcript
    report_json = json.dumps(payload, ensure_ascii=False)

    with _connection() as conn, conn:
        cursor = conn.execute(
            """
            INSERT INTO reports
                (created_at, filename, teacher_id, teacher_name, score, report_json)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                created_at,
                filename,
                teacher_id,
                teacher_name,
                analysis.overall_score,
                report_json,
            ),
        )
        report_id = int(cursor.lastrowid)

    return ReportResponse(
        id=report_id,
        created_at=created_at,
        filename=filename,
        teacher_id=teacher_id,
        teacher_name=teacher_name,
        transcript=transcript,
        **analysis.model_dump(),
    )


def list_reports(teacher_id: int | None = None) -> list[HistoryItem]:
    query = """
        SELECT
            id,
            created_at,
            teacher_id,
            teacher_name,
            score,
            COALESCE(json_extract(report_json, '$.topic'), 'Тема не определена') AS topic
        FROM reports
    """
    params: list[Any] = []
    if teacher_id is not None:
        query += " WHERE teacher_id = ?"
        params.append(teacher_id)
    query += " ORDER BY id DESC"

    with _connection() as conn:
        rows = conn.execute(query, params).fetchall()

    return [
        HistoryItem(
            id=row["id"],
            created_at=row["created_at"],
            teacher_id=row["teacher_id"],
            teacher_name=row["teacher_name"],
            topic=row["topic"],
            score=row["score"],
        )
        for row in rows
    ]


def get_report(report_id: int) -> ReportResponse | None:
    with _connection() as conn:
        row = conn.execute(
            """
            SELECT id, created_at, filename, teacher_id, teacher_name, report_json
            FROM reports
            WHERE id = ?
            """,
            (report_id,),
        ).fetchone()

    if row is None:
        return None

    payload = json.loads(row["report_json"])
    transcript = payload.pop("transcript", "")
    return ReportResponse(
        id=row["id"],
        created_at=row["created_at"],
        filename=row["filename"],
        teacher_id=row["teacher_id"],
        teacher_name=row["teacher_name"],
        transcript=transcript,
        **payload,
    )


# ---------- Аналитика для кабинетов ----------


def _average(values: list[int]) -> float | None:
    return round(sum(values) / len(values), 1) if values else None


def _append_unique(target: list[str], values: object) -> None:
    if not isinstance(values, list):
        return
    for value in values:
        if not isinstance(value, str) or not value.strip():
            continue
        text = value.strip()
        if text not in target:
            target.append(text)
        if len(target) >= _INSIGHT_LIST_LIMIT:
            return


def teacher_insights(teacher_id: int) -> TeacherInsights:
    with _connection() as conn:
        rows = conn.execute(
            """
            SELECT created_at, score, report_json
            FROM reports
            WHERE teacher_id = ?
            ORDER BY created_at DESC, id DESC
            """,
            (teacher_id,),
        ).fetchall()

    scores: list[int] = []
    checklist_scores: list[int] = []
    stage_counts = {
        key: {"passed": 0, "partial": 0, "failed": 0} for key in STAGE_KEYS
    }
    filler_totals: dict[str, int] = {}
    speech_issues: list[str] = []
    weak_points: list[str] = []
    recommendations: list[str] = []
    trend: list[InsightLesson] = []

    now = datetime.now(timezone.utc)
    current_start = now - timedelta(days=30)
    previous_start = now - timedelta(days=60)
    current_scores: list[int] = []
    previous_scores: list[int] = []

    for row in rows:
        score = int(row["score"])
        scores.append(score)
        created_at = _parse_datetime(row["created_at"])
        trend.append(InsightLesson(created_at=created_at, score=score))
        if created_at >= current_start:
            current_scores.append(score)
        elif created_at >= previous_start:
            previous_scores.append(score)

        try:
            data = json.loads(row["report_json"] or "{}")
        except ValueError:
            data = {}
        if not isinstance(data, dict):
            data = {}

        checklist = data.get("checklist")
        checklist = checklist if isinstance(checklist, dict) else {}
        stage_score = 0
        valid_stages = True
        for key in STAGE_KEYS:
            stage = checklist.get(key)
            status = stage.get("status") if isinstance(stage, dict) else None
            if status in stage_counts[key]:
                stage_counts[key][status] += 1
                stage_score += STAGE_WEIGHTS[status]
            else:
                valid_stages = False
        if valid_stages:
            checklist_scores.append(stage_score)

        metrics = data.get("speech_metrics")
        metrics = metrics if isinstance(metrics, dict) else {}
        fillers = metrics.get("filler_words")
        if isinstance(fillers, list):
            for item in fillers:
                if not isinstance(item, dict):
                    continue
                word = item.get("word")
                if not isinstance(word, str) or not word.strip():
                    continue
                count = item.get("count")
                amount = (
                    int(count)
                    if isinstance(count, (int, float)) and not isinstance(count, bool) and count > 0
                    else 1
                )
                word = word.strip()
                filler_totals[word] = filler_totals.get(word, 0) + amount
        _append_unique(speech_issues, metrics.get("speech_issues"))

        methodist_view = data.get("methodist_view")
        methodist_view = methodist_view if isinstance(methodist_view, dict) else {}
        _append_unique(weak_points, methodist_view.get("weak_points"))

        teacher_view = data.get("teacher_view")
        teacher_view = teacher_view if isinstance(teacher_view, dict) else {}
        _append_unique(recommendations, teacher_view.get("recommendations"))

    current_average = _average(current_scores)
    previous_average = _average(previous_scores)
    delta = (
        round(current_average - previous_average, 1)
        if current_average is not None and previous_average is not None
        else None
    )

    return TeacherInsights(
        lesson_count=len(scores),
        average_score=_average(scores),
        average_checklist_score=_average(checklist_scores),
        stages=[
            StageStat(
                stage=key,
                passed=stage_counts[key]["passed"],
                partial=stage_counts[key]["partial"],
                failed=stage_counts[key]["failed"],
            )
            for key in STAGE_KEYS
        ],
        filler_words=[
            FillerStat(word=word, count=count)
            for word, count in sorted(
                filler_totals.items(), key=lambda pair: (-pair[1], pair[0])
            )[:_INSIGHT_LIST_LIMIT]
        ],
        speech_issues=speech_issues,
        weak_points=weak_points,
        recommendations=recommendations,
        comparison=PeriodComparison(
            current=PeriodStats(
                lessons=len(current_scores), average_score=current_average
            ),
            previous=PeriodStats(
                lessons=len(previous_scores), average_score=previous_average
            ),
            delta=delta,
        ),
        trend=list(reversed(trend))[-12:],
    )
