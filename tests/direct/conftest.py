"""Shared fixtures for the Outvoted contract tests (direct mode: web and model calls are mocked).

tests/conftest.py (the Windows workaround) still applies; this file only adds fixtures.
"""
from pathlib import Path

import pytest
from gltest.direct import wasi_mock

from outvoted_mocks import roundtrip
from twin import build

ROOT = Path(__file__).resolve().parents[2]
# The tests load the GenVM v0.2.16 twin of contracts/outvoted.py (tests/direct/twin.py): the same logic with the
# header, imports, base class and consensus call of the SDK the installed test tool can run.
CONTRACT = str(build())
NOW = "2026-11-09T12:00:00Z"


class NetLog:
    """Every URL fetched or rendered and every prompt sent, in order. The mocks still answer."""

    def __init__(self):
        self.urls, self.renders, self.prompts = [], [], []

    def reset(self):
        self.urls.clear()
        self.renders.clear()
        self.prompts.clear()

    def prompt(self, needle):
        found = [p for p in self.prompts if needle in p]
        assert found, f"no prompt contains {needle!r}"
        return found[-1]


@pytest.fixture
def net(monkeypatch):
    log = NetLog()
    web, render, llm = wasi_mock._handle_web_request, wasi_mock._handle_web_render, wasi_mock._handle_llm_request

    def on_web(vm, data):
        log.urls.append(data.get("url", ""))
        return web(vm, data)

    def on_render(vm, data):
        log.renders.append(data.get("url", ""))
        return render(vm, data)

    def on_llm(vm, data):
        log.prompts.append(data.get("prompt", ""))
        return llm(vm, data)

    monkeypatch.setattr(wasi_mock, "_handle_web_request", on_web)
    monkeypatch.setattr(wasi_mock, "_handle_web_render", on_render)
    monkeypatch.setattr(wasi_mock, "_handle_llm_request", on_llm)
    return log


@pytest.fixture
def deploy(direct_vm, direct_deploy, direct_alice, net):
    def _deploy(start_id=1):
        direct_vm.warp(NOW)
        direct_vm.sender = direct_alice
        return direct_deploy(CONTRACT, start_id)
    return _deploy


@pytest.fixture
def c(deploy):
    return deploy(1)


@pytest.fixture
def vote(direct_vm):
    """Run the captured validator against the leader's result (or a replacement) as GenVM would."""
    def _vote(leader_result=None, index=-1):
        stored = direct_vm._captured_validators[index][0]
        result = stored if leader_result is None else leader_result
        return direct_vm.run_validator(leader_result=roundtrip(result), index=index)
    return _vote


@pytest.fixture
def leader_out(direct_vm):
    """The leader's result of the latest consensus block."""
    return lambda index=-1: direct_vm._captured_validators[index][0]
