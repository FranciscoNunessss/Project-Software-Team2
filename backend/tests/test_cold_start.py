"""I4: precompiled bytecode in the image and the manual cold-start measurement client."""

import importlib.util
import json
import re
import sys
from pathlib import Path

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[2]


def script(name):
    spec = importlib.util.spec_from_file_location(f"{name}_i4", ROOT / "scripts" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def cold():
    return script("measure_cold_start")


def factory(handler):
    return lambda **kwargs: httpx.Client(transport=httpx.MockTransport(handler), **kwargs)


# --- the image -----------------------------------------------------------------------------


def test_dockerfile_precompiles_dependency_and_application_bytecode():
    text = (ROOT / "backend" / "Dockerfile").read_text(encoding="utf-8")
    dependencies, runtime = text.split("AS runtime", 1)
    assert re.search(r"UV_COMPILE_BYTECODE=1", dependencies)
    assert "uv sync --locked --no-dev" in dependencies
    # Application code is compiled after it is copied and before the unprivileged user.
    copy_app = runtime.index("COPY backend/app")
    compile_app = runtime.index("python -m compileall -q backend/app")
    assert copy_app < compile_app < runtime.index("USER adaptai")
    # Runtime still never writes bytecode itself.
    assert "PYTHONDONTWRITEBYTECODE=1" in runtime


def test_ci_checks_bytecode_inside_the_built_container():
    ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    containers = ci.split("\n  containers:", 1)[1].split("\n  backend:", 1)[0]
    assert "python - < scripts/check_bytecode.py" in containers
    assert containers.index("up --build") < containers.index("check_bytecode.py")


def test_bytecode_check_reports_found_missing_and_absent(tmp_path, monkeypatch, capsys):
    check = script("check_bytecode")
    package = tmp_path / "i4pkg"
    package.mkdir()
    (package / "__init__.py").write_text("")
    (package / "compiled.py").write_text("VALUE = 1\n")
    (package / "plain.py").write_text("VALUE = 2\n")
    import py_compile

    py_compile.compile(str(package / "compiled.py"), doraise=True)
    monkeypatch.syspath_prepend(str(tmp_path))
    monkeypatch.delenv("PYTHONPYCACHEPREFIX", raising=False)
    monkeypatch.setattr(sys, "pycache_prefix", None)
    results = check.check(("i4pkg.compiled", "i4pkg.plain", "i4pkg.nothing"))
    assert results == {"i4pkg.compiled": True, "i4pkg.plain": False, "i4pkg.nothing": None}
    assert check.main(["i4pkg.compiled"]) == 0
    assert check.main(["i4pkg.compiled", "i4pkg.plain"]) == 1
    assert "i4pkg.plain: missing" in capsys.readouterr().out


# --- the measurement client ----------------------------------------------------------------


@pytest.mark.parametrize(
    "origin",
    [
        "http://example.com",
        "https://user:pass@example.com",
        "https://example.com/api",
        "https://example.com?x=1",
        "ftp://example.com",
    ],
)
def test_origin_must_be_https_without_credentials_or_path(cold, origin):
    with pytest.raises(ValueError):
        cold.checked_origin(origin)


def test_local_http_is_allowed(cold):
    assert cold.checked_origin("http://127.0.0.1:8000/") == "http://127.0.0.1:8000"
    assert cold.checked_origin("https://api.example.com") == "https://api.example.com"


def test_token_only_from_environment_and_must_be_a_personal_token(cold):
    assert cold.read_token({}) is None
    assert cold.read_token({cold.TOKEN_VARIABLE: " adaptai_pat_x "}) == "adaptai_pat_x"
    with pytest.raises(ValueError):
        cold.read_token({cold.TOKEN_VARIABLE: "sk-provider-key"})


def test_first_and_warm_samples_keep_no_body_or_token(cold, tmp_path, capsys):
    seen = []

    def handler(request):
        seen.append((request.url.path, request.headers.get("authorization")))
        return httpx.Response(200, json={"secret_body": "PRIVATE"})

    output = tmp_path / "before.json"
    code = cold.main(
        [
            "measure",
            "--origin",
            "https://api.example.com",
            "--label",
            "before",
            "--idle-minutes",
            "30",
            "--warm-repeats",
            "2",
            "--output",
            str(output),
        ],
        environ={cold.TOKEN_VARIABLE: "adaptai_pat_SECRET"},
        client_factory=factory(handler),
    )
    assert code == 0
    text = output.read_text()
    report = json.loads(text)
    assert [s["phase"] for s in report["samples"]] == ["first"] * 2 + ["warm"] * 4
    assert {s["request"] for s in report["samples"]} == {"health", "chats"}
    assert ("/api/health", None) in seen and ("/api/chats", "Bearer adaptai_pat_SECRET") in seen
    printed = capsys.readouterr().out
    for leaked in ("PRIVATE", "adaptai_pat_SECRET", "secret_body"):
        assert leaked not in text and leaked not in printed
    assert report["origin_host"] == "api.example.com" and report["token_used"] is True


def test_without_token_only_health_is_measured(cold, tmp_path):
    def handler(request):
        assert request.url.path == "/api/health"
        return httpx.Response(200)

    output = tmp_path / "r.json"
    assert (
        cold.main(
            [
                "measure",
                "--origin",
                "https://h.example",
                "--label",
                "after",
                "--idle-minutes",
                "0",
                "--warm-repeats",
                "0",
                "--output",
                str(output),
            ],
            environ={},
            client_factory=factory(handler),
        )
        == 0
    )
    report = json.loads(output.read_text())
    assert len(report["samples"]) == 1 and report["token_used"] is False


@pytest.mark.parametrize(
    ("exception", "outcome"),
    [(httpx.ReadTimeout("slow"), "timeout"), (httpx.ConnectError("down"), "network_error")],
)
def test_timeouts_and_network_errors_are_visible_failures(cold, tmp_path, exception, outcome):
    def handler(request):
        raise exception

    output = tmp_path / "r.json"
    code = cold.main(
        [
            "measure",
            "--origin",
            "https://h.example",
            "--label",
            "before",
            "--idle-minutes",
            "15",
            "--warm-repeats",
            "0",
            "--output",
            str(output),
        ],
        environ={},
        client_factory=factory(handler),
    )
    sample = json.loads(output.read_text())["samples"][0]
    assert code == 1 and sample["outcome"] == outcome and sample["status"] is None


def test_redirects_are_not_followed_and_count_as_errors(cold, tmp_path):
    def handler(request):
        if request.url.host != "h.example":
            raise AssertionError("redirect followed")
        return httpx.Response(302, headers={"location": "https://elsewhere.example/"})

    output = tmp_path / "r.json"
    code = cold.main(
        [
            "measure",
            "--origin",
            "https://h.example",
            "--label",
            "before",
            "--idle-minutes",
            "15",
            "--warm-repeats",
            "0",
            "--output",
            str(output),
        ],
        environ={},
        client_factory=factory(handler),
    )
    sample = json.loads(output.read_text())["samples"][0]
    assert code == 1 and sample["outcome"] == "http_error" and sample["status"] == 302


@pytest.mark.parametrize(
    "extra",
    [["--warm-repeats", "21"], ["--timeout", "0"], ["--idle-minutes", "-1"]],
)
def test_invalid_budgets_stop_before_any_request(cold, tmp_path, extra, capsys):
    def handler(request):
        raise AssertionError("no request expected")

    args = [
        "measure",
        "--origin",
        "https://h.example",
        "--label",
        "before",
        "--idle-minutes",
        "15",
        "--output",
        str(tmp_path / "r.json"),
    ]
    for i in range(0, len(extra), 2):
        if extra[i] in args:
            args[args.index(extra[i]) + 1] = extra[i + 1]
        else:
            args += extra[i : i + 2]
    assert cold.main(args, environ={}, client_factory=factory(handler)) == 3
    assert not (tmp_path / "r.json").exists()
    assert "Not run" in capsys.readouterr().err


def report(cold, label, first, warm, **overrides):
    samples = [
        {
            "request": "health",
            "phase": "first",
            "status": 200,
            "outcome": "ok",
            "first_byte_ms": first,
            "total_ms": first,
        }
    ]
    samples += [
        {
            "request": "health",
            "phase": "warm",
            "status": 200,
            "outcome": "ok",
            "first_byte_ms": w,
            "total_ms": w,
        }
        for w in warm
    ]
    base = cold.build_report(
        label=label,
        origin="https://h.example",
        idle_minutes=30,
        build="abc",
        token_used=False,
        samples=samples,
    )
    return {**base, **overrides}


def test_compare_reports_the_change_for_matching_runs(cold):
    result = cold.compare(
        report(cold, "before", 45000, [300, 200, 250]), report(cold, "after", 1200, [210, 190])
    )
    assert result["comparable"] is True
    assert result["rows"]["health/first"] == {
        "before_ms": 45000,
        "after_ms": 1200,
        "change_ms": -43800,
    }
    assert result["rows"]["health/warm"]["before_ms"] == 250


def test_compare_refuses_different_idle_windows_or_targets(cold):
    result = cold.compare(
        report(cold, "before", 45000, [300]),
        report(cold, "after", 1200, [200], idle_minutes_declared=5, origin_host="other.example"),
    )
    assert result["comparable"] is False
    assert {"idle_minutes_declared", "origin_host"} <= set(result["differences"])


def test_compare_rejects_tampered_reports(cold):
    bad = report(cold, "before", 1, [1])
    bad["samples"][0]["total_ms"] = -5
    with pytest.raises(ValueError):
        cold.compare(bad, report(cold, "after", 1, [1]))
    with pytest.raises(ValueError):
        cold.compare({"format": "other"}, report(cold, "after", 1, [1]))


def test_compare_command_exit_codes(cold, tmp_path, capsys):
    before, after = tmp_path / "b.json", tmp_path / "a.json"
    before.write_text(json.dumps(report(cold, "before", 40000, [300])))
    after.write_text(json.dumps(report(cold, "after", 900, [250])))
    assert cold.main(["compare", str(before), str(after)]) == 0
    assert cold.main(["compare", str(before), str(tmp_path / "missing.json")]) == 2
    capsys.readouterr()
