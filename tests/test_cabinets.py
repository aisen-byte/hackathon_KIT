"""Личные кабинеты: вход, роли, доступ к отчётам и аналитика педагога."""

import os
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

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


if __name__ == "__main__":
    unittest.main()
