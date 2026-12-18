"""Личные кабинеты: вход, роли, доступ к отчётам и аналитика педагога."""

import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi.testclient import TestClient

from backend import database
from backend.demo_service import build_demo_analysis
from backend.main import app


class CabinetsTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._env_backup = {
            name: os.environ.get(name)
            for name in ("GIGACHAT_CREDENTIALS", "DATABASE_URL")
        }
        os.environ.pop("GIGACHAT_CREDENTIALS", None)
        os.environ["DATABASE_URL"] = (
            "sqlite:///" + (Path(self._tmp.name) / "test.db").as_posix()
        )
        self._client_context = TestClient(app)
        self.client = self._client_context.__enter__()

    def tearDown(self) -> None:
        self._client_context.__exit__(None, None, None)
        for name, value in self._env_backup.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value
        self._tmp.cleanup()

    def login(self, login: str, password: str):
        return self.client.post(
            "/api/auth/login", json={"login": login, "password": password}
        )

    def logout(self) -> None:
        self.assertEqual(self.client.post("/api/auth/logout").status_code, 200)

    def test_requires_login(self) -> None:
        for url in ("/api/history", "/api/teachers", "/api/insights", "/api/auth/me"):
            with self.subTest(url=url):
                self.assertEqual(self.client.get(url).status_code, 401)
        self.assertEqual(
            self.client.post(
                "/api/video-summary",
                json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"},
            ).status_code,
            401,
        )
        self.assertEqual(
            self.client.post(
                "/api/analyze",
                files={"file": ("urok.wav", b"audio", "audio/wav")},
            ).status_code,
            401,
        )

    def test_bad_credentials(self) -> None:
        self.assertEqual(self.login("teacher", "wrong").status_code, 401)
        self.assertEqual(self.login("unknown", "teacher123").status_code, 401)
        self.assertEqual(self.login("", "").status_code, 422)

    def test_login_me_logout(self) -> None:
        response = self.login("methodist", "methodist123")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["role"], "methodist")

        me = self.client.get("/api/auth/me")
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.json()["login"], "methodist")

        self.logout()
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)

    def test_methodist_teachers_and_teacher_forbidden(self) -> None:
        self.login("teacher", "teacher123")
        self.assertEqual(self.client.get("/api/teachers").status_code, 403)
        self.logout()

        self.login("methodist", "methodist123")
        teachers = self.client.get("/api/teachers").json()
        self.assertEqual({item["login"] for item in teachers}, {"teacher", "petrov"})
        self.assertTrue(all(item["lesson_count"] == 0 for item in teachers))

    def test_teacher_analyze_and_access_isolation(self) -> None:
        self.login("teacher", "teacher123")
        response = self.client.post(
            "/api/analyze",
            files={"file": ("urok.wav", b"audio", "audio/wav")},
        )
        self.assertEqual(response.status_code, 201)
        report = response.json()
        self.assertEqual(report["teacher_name"], "Анна Иванова")
        self.assertIsInstance(report["teacher_id"], int)
        self.assertGreaterEqual(report["checklist_score"], 0)
        self.assertLessEqual(report["checklist_score"], 10)

        mine = self.client.get("/api/history").json()
        self.assertEqual([item["id"] for item in mine], [report["id"]])
        self.logout()

        self.login("petrov", "petrov123")
        self.assertEqual(self.client.get("/api/history").json(), [])
        self.assertEqual(
            self.client.get(f"/api/report/{report['id']}").status_code, 404
        )
        insights = self.client.get("/api/insights").json()
        self.assertEqual(insights["lesson_count"], 0)
        self.assertIsNone(insights["average_score"])
        self.logout()

        self.login("methodist", "methodist123")
        all_items = self.client.get("/api/history").json()
        self.assertEqual([item["id"] for item in all_items], [report["id"]])
        self.assertEqual(
            self.client.get(f"/api/report/{report['id']}").status_code, 200
        )

        teacher = next(
            item
            for item in self.client.get("/api/teachers").json()
            if item["login"] == "teacher"
        )
        self.assertEqual(teacher["lesson_count"], 1)
        self.assertEqual(teacher["average_score"], report["overall_score"])
        filtered = self.client.get(
            "/api/history", params={"teacher_id": teacher["id"]}
        ).json()
        self.assertEqual([item["id"] for item in filtered], [report["id"]])

        insights = self.client.get(
            "/api/insights", params={"teacher_id": teacher["id"]}
        ).json()
        self.assertEqual(insights["lesson_count"], 1)
        self.assertEqual(insights["average_score"], report["overall_score"])
        self.assertEqual(
            insights["average_checklist_score"], float(report["checklist_score"])
        )
        self.assertEqual(len(insights["stages"]), 5)
        self.assertEqual(insights["comparison"]["current"]["lessons"], 1)
        self.assertIsNone(insights["comparison"]["delta"])
        self.assertTrue(insights["recommendations"])
        self.assertTrue(insights["weak_points"])
        self.assertTrue(insights["trend"])

    def test_methodist_analyze_for_teacher(self) -> None:
        self.login("methodist", "methodist123")
        teachers = self.client.get("/api/teachers").json()
        petrov = next(item for item in teachers if item["login"] == "petrov")

        missing = self.client.post(
            "/api/analyze",
            files={"file": ("urok.wav", b"audio", "audio/wav")},
        )
        self.assertEqual(missing.status_code, 422)

        unknown = self.client.post(
            "/api/analyze",
            data={"teacher_id": "9999"},
            files={"file": ("urok.wav", b"audio", "audio/wav")},
        )
        self.assertEqual(unknown.status_code, 404)

        response = self.client.post(
            "/api/analyze",
            data={"teacher_id": str(petrov["id"])},
            files={"file": ("urok.wav", b"audio", "audio/wav")},
        )
        self.assertEqual(response.status_code, 201)
        report = response.json()
        self.assertEqual(report["teacher_id"], petrov["id"])
        self.assertEqual(report["teacher_name"], "Пётр Петров")

        items = self.client.get(
            "/api/history", params={"teacher_id": petrov["id"]}
        ).json()
        self.assertEqual([item["id"] for item in items], [report["id"]])

        self.assertEqual(self.client.get("/api/insights").status_code, 422)
        self.assertEqual(
            self.client.get(
                "/api/insights", params={"teacher_id": petrov["id"] + 100}
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.get(
                "/api/history", params={"teacher_id": petrov["id"] + 100}
            ).status_code,
            404,
        )

    def test_login_is_case_insensitive(self) -> None:
        db_path = Path(self._tmp.name) / "test.db"
        with closing(sqlite3.connect(db_path)) as conn, conn:
            conn.execute("UPDATE users SET login = 'Teacher' WHERE login = 'teacher'")
        response = self.login(" teacher ", "teacher123")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["login"], "Teacher")

    def test_teacher_cannot_access_other_teachers_data(self) -> None:
        self.login("teacher", "teacher123")
        teacher_id = self.client.get("/api/auth/me").json()["id"]
        report = self.client.post(
            "/api/analyze",
            files={"file": ("urok.wav", b"audio", "audio/wav")},
        ).json()
        self.logout()

        self.login("petrov", "petrov123")
        insights = self.client.get(
            "/api/insights", params={"teacher_id": teacher_id}
        ).json()
        self.assertEqual(insights["lesson_count"], 0)
        self.assertIsNone(insights["average_score"])
        self.assertEqual(
            self.client.get("/api/history", params={"teacher_id": teacher_id}).json(),
            [],
        )
        self.assertEqual(
            self.client.get(f"/api/report/{report['id']}").status_code, 404
        )
        self.logout()

        self.login("methodist", "methodist123")
        methodist_id = self.client.get("/api/auth/me").json()["id"]
        self.assertEqual(
            self.client.get(
                "/api/insights", params={"teacher_id": methodist_id}
            ).status_code,
            404,
        )

    def test_insights_aggregation_and_period_comparison(self) -> None:
        self.login("teacher", "teacher123")
        teacher = self.client.get("/api/auth/me").json()
        base = build_demo_analysis()
        saved = [
            database.save_report(
                filename=f"urok-{score}.wav",
                teacher_id=teacher["id"],
                teacher_name=teacher["full_name"],
                analysis=base.model_copy(update={"overall_score": score}),
                transcript="Транскрипт занятия.",
            )
            for score in (4, 6, 8)
        ]

        now = datetime.now(timezone.utc)
        created = [
            (now - timedelta(days=45)).isoformat(timespec="seconds").replace("+00:00", "Z"),
            (now - timedelta(days=5)).isoformat(timespec="seconds").replace("+00:00", "Z"),
            (now - timedelta(days=1)).isoformat(timespec="seconds").replace("+00:00", "Z"),
        ]
        db_path = Path(self._tmp.name) / "test.db"
        with closing(sqlite3.connect(db_path)) as conn, conn:
            conn.executemany(
                "UPDATE reports SET created_at = ? WHERE id = ?",
                [(created[index], saved[index].id) for index in range(3)],
            )

        response = self.client.get("/api/insights")
        self.assertEqual(response.status_code, 200)
        insights = response.json()
        self.assertEqual(insights["lesson_count"], 3)
        self.assertEqual(insights["average_score"], 6.0)
        self.assertEqual(insights["average_checklist_score"], 6.0)

        stages = {item["stage"]: item for item in insights["stages"]}
        self.assertEqual(
            stages["greeting"],
            {"stage": "greeting", "passed": 3, "partial": 0, "failed": 0},
        )
        self.assertEqual(stages["goal_setting"]["partial"], 3)
        self.assertEqual(stages["summary_wrapup"]["failed"], 3)

        self.assertEqual(
            insights["filler_words"],
            [{"word": "ну", "count": 9}, {"word": "как бы", "count": 3}],
        )
        self.assertEqual(insights["comparison"]["current"], {"lessons": 2, "average_score": 7.0})
        self.assertEqual(insights["comparison"]["previous"], {"lessons": 1, "average_score": 4.0})
        self.assertEqual(insights["comparison"]["delta"], 3.0)
        self.assertEqual([item["score"] for item in insights["trend"]], [4, 6, 8])

    def test_expired_session_rejected(self) -> None:
        self.login("teacher", "teacher123")
        db_path = Path(self._tmp.name) / "test.db"
        with closing(sqlite3.connect(db_path)) as conn, conn:
            conn.execute("UPDATE sessions SET created_at = '2000-01-01T00:00:00Z'")
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)

    def test_migrates_legacy_reports_table(self) -> None:
        db_path = Path(self._tmp.name) / "legacy.db"
        os.environ["DATABASE_URL"] = "sqlite:///" + db_path.as_posix()
        payload = build_demo_analysis().model_dump(mode="json")
        payload["transcript"] = "Старый транскрипт."
        with closing(sqlite3.connect(db_path)) as conn, conn:
            conn.execute(
                """
                CREATE TABLE reports (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    teacher_name TEXT,
                    score INTEGER NOT NULL CHECK (score BETWEEN 1 AND 10),
                    report_json TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                INSERT INTO reports (created_at, filename, teacher_name, score, report_json)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    "2026-01-01T10:00:00Z",
                    "old.wav",
                    "Иван Петров",
                    8,
                    json.dumps(payload, ensure_ascii=False),
                ),
            )

        database.init_db()
        with closing(sqlite3.connect(db_path)) as conn, conn:
            columns = {row[1] for row in conn.execute("PRAGMA table_info(reports)")}
            self.assertIn("teacher_id", columns)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM users").fetchone()[0], 3)
            conn.execute(
                "INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)",
                ("old-token", 1, "2000-01-01T00:00:00Z"),
            )
        database.init_db()
        database.init_db()
        with closing(sqlite3.connect(db_path)) as conn, conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM users").fetchone()[0], 3)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0], 0)

        legacy = database.list_reports()
        self.assertEqual(len(legacy), 1)
        self.assertIsNone(legacy[0].teacher_id)
        self.assertEqual(legacy[0].teacher_name, "Иван Петров")
        self.assertEqual(legacy[0].topic, payload["topic"])


if __name__ == "__main__":
    unittest.main()
