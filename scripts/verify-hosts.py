"""Exercise an extracted marketplace with native hosts and loopback model replies."""

import argparse
import json
import os
import re
import secrets
import shutil
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


class ExpectedReply:
    def __init__(self, endpoint):
        self.endpoint = endpoint
        self.answer = "fixture-" + secrets.token_hex(16)
        self.hit = threading.Event()

    def serve(self, endpoint):
        if endpoint != self.endpoint:
            return "unexpected endpoint"
        self.hit.set()
        return self.answer

    def accepts(self, text):
        return self.hit.is_set() and text == self.answer


def tool_result(payload, action):
    for message in reversed(payload.get("messages", [])):
        content = message.get("content")
        if message.get("role") != "user" or not isinstance(content, list):
            continue
        for block in content:
            if block.get("type") != "tool_result" or block.get("tool_use_id") != "toolu_" + action:
                continue
            if block.get("is_error"):
                return ""
            parts = block.get("content", "")
            if isinstance(parts, str):
                return parts
            return "\n".join(part["text"] for part in parts if part.get("type") == "text")
    return ""


class ModelFixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        data = self.rfile.read(int(self.headers["Content-Length"]))
        path = self.path.split("?")[0]
        endpoint = path.rsplit("/", 1)[-1]
        answer = self.server.expected.serve(endpoint)
        if b"Review independently." in data:
            severity = "P1" if path.endswith("/messages") else "P2"
            self.server.review_hits[endpoint].set()
            finding = dict(file="sample.txt", line=1, severity=severity, title=self.server.review_title, evidence="fixture")
            answer = json.dumps({"findings": [finding]})
        if path.endswith("/messages"):
            events = self.claude_events(data, answer)
        elif path.endswith("/responses"):
            events = self.codex_events(answer)
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for event in events:
            self.wfile.write(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n".encode())

    def claude_events(self, data, answer):
        message = dict(id="msg_1", type="message", role="assistant", model="claude-sonnet-4-6",
                       content=[], stop_reason=None, stop_sequence=None, usage=dict(input_tokens=20, output_tokens=3))
        block = dict(type="text", text="")
        delta = dict(type="text_delta", text=answer)
        stop = "end_turn"
        prefix = "mcp__plugin_agents-muejeje_muejeje__"
        payload = json.loads(data)
        if any(item.get("name") == prefix + "delegate" for item in payload.get("tools", [])):
            capabilities = tool_result(payload, "capabilities")
            result = tool_result(payload, "delegate")
            action = None
            if capabilities:
                if self.server.marker in capabilities:
                    self.server.claude_profile.set()
                if self.server.claude_profile.is_set() and not self.server.preflight:
                    if not result:
                        action = "delegate"
                        args = dict(cwd=str(self.server.project), goal="Return the fixture response.", waitMs=25000)
                    elif (self.server.expected.hit.is_set() and self.server.expected.answer in result
                          and re.search(r'"jobId"\s*:\s*"[0-9a-f-]{36}"', result)):
                        self.server.received.set()
            else:
                action = "capabilities"
                args = dict(cwd=str(self.server.project), provider="codex")
            if action:
                block = dict(type="tool_use", id="toolu_" + action, name=prefix + action, input={})
                delta = dict(type="input_json_delta", partial_json=json.dumps(args))
                stop = "tool_use"
        return [
            dict(type="message_start", message=message),
            dict(type="content_block_start", index=0, content_block=block),
            dict(type="content_block_delta", index=0, delta=delta),
            dict(type="content_block_stop", index=0),
            dict(type="message_delta", delta=dict(stop_reason=stop, stop_sequence=None), usage=dict(output_tokens=3)),
            dict(type="message_stop"),
        ]

    @staticmethod
    def codex_events(answer):
        item = dict(id="msg_1", type="message", role="assistant", phase="final_answer", status="completed",
                    content=[dict(type="output_text", text=answer, annotations=[])])
        result = dict(id="resp_1", status="completed", output=[item], usage=dict(input_tokens=19, output_tokens=7, total_tokens=26))
        return [
            dict(type="response.created", response=dict(id="resp_1", status="in_progress")),
            dict(type="response.output_item.done", output_index=0, item=item),
            dict(type="response.completed", response=result),
        ]


def exercise_codex(proc, project, server, preflight):
    sequence = 0

    def request(method, params, notify=False):
        nonlocal sequence
        sequence += 1
        message = dict(method=method, params=params)
        if not notify:
            message["id"] = sequence
        proc.stdin.write(json.dumps(message) + "\n")
        proc.stdin.flush()
        if notify:
            return
        for line in proc.stdout:
            reply = json.loads(line)
            if reply.get("id") == sequence and "method" not in reply:
                require("result" in reply, f"App Server rejected {method}")
                return reply["result"]
        raise RuntimeError(f"App Server disconnected during {method}")

    def call(tool, **args):
        params = dict(threadId=thread, server="muejeje", tool=tool, arguments=args)
        response = request("mcpServer/tool/call", params)
        if response.get("isError"):
            message = response["content"][-1]["text"]
            if message.startswith("{"):
                message = json.loads(message).get("error", "No error detail")
            raise RuntimeError(f"{tool} failed: {message[:240]}")
        content = response["content"]
        return json.loads(content[-1]["text"]), content[0]["text"]

    def completed(tool, **args):
        job, text = call(tool, **args)
        for _ in range(3):
            if job["status"] != "running":
                break
            job, text = call("poll", jobId=job["jobId"], waitMs=20000)
        require(job["status"] == "completed", f"{tool} ended in state {job['status']}")
        return job, text

    info = dict(name="muejeje_test", title="Muejeje test", version="1")
    request("initialize", dict(clientInfo=info, capabilities=dict(experimentalApi=True)))
    request("initialized", {}, notify=True)
    cwd = str(project)
    start = request("thread/start", dict(cwd=cwd, approvalPolicy="never", sandbox="read-only"))
    thread = start["thread"]["id"]
    servers = request("mcpServerStatus/list", dict(threadId=thread))["data"]
    require(any(s["name"] == "muejeje" and len(s["tools"]) == 8 for s in servers), "Expected eight tools")
    catalog, _ = call("capabilities", provider="codex", cwd=cwd)
    require(catalog["models"] and isinstance(catalog["skills"], list), "Missing Codex catalog")
    require(server.marker in catalog["skills"], "Child Codex did not load the disposable profile. Refusing delegation.")
    claude, _ = call("capabilities", provider="claude", cwd=cwd)
    require(claude["version"], "Missing Claude version")
    print("Codex discovered eight tools, the Codex catalog and the Claude CLI")
    print("Confirmed the child profile using a unique skill marker")
    if preflight:
        return
    for provider, transport in [("claude", "cli"), ("codex", "app-server"), ("codex", "sdk")]:
        args = dict(provider=provider, transport=transport, cwd=cwd, goal="Return the fixture response.", waitMs=25000)
        for turn in range(2):
            server.expected = ExpectedReply("messages" if provider == "claude" else "responses")
            job, text = completed("delegate", **args)
            require(server.expected.accepts(text), f"Failed {transport} turn {turn}")
            if turn:
                require(job["sessionId"] == args["sessionId"], f"Session changed on {transport}")
            args["sessionId"] = job["sessionId"]
        print(f"{provider} {transport} returned the expected answer and resumed the same session")
    for hit in server.review_hits.values():
        hit.clear()
    job, text = completed("compare", cwd=cwd, goal="Review changes", waitMs=20000)
    require(all(hit.is_set() for hit in server.review_hits.values()), "Missing a loopback review")
    require("Severity mismatch [claude P1, codex P2]" in text and server.review_title in text, "Expected both severities")
    check, _ = call("verify_review", jobId=job["jobId"])
    require(check["verdict"] == "fresh", "Expected a fresh receipt")
    (project / "sample.txt").write_text("changed after review\n")
    check, _ = call("verify_review", jobId=job["jobId"])
    require(check["verdict"] == "stale", "Expected a stale receipt")
    print("Comparison preserved the disagreement and detected subsequent edits")


def isolate_plugin(root, market, env):
    # Hosts can filter the parent environment when starting MCP servers.
    # Supply disposable profiles at the Node entry point of a test-only copy.
    copy = shutil.copytree(market, root / "marketplace")
    plugin = copy / "plugins/agents-muejeje"
    bootstrap = root / "profiles.mjs"
    bootstrap.write_text(
        'for (const name of Object.keys(process.env)) {\n'
        '  if (!["MUEJEJE_HOST", "MUEJEJE_CHILD"].includes(name)) delete process.env[name];\n'
        '}\nObject.assign(process.env, ' + json.dumps(env) + ');\n', encoding="utf-8")
    for file in [plugin / "mcp.json", plugin / ".claude-plugin/plugin.json"]:
        config = json.loads(file.read_text(encoding="utf-8"))
        command = config["mcpServers"]["muejeje"]
        require(command["command"] == "node", "Expected a Node MCP entry point")
        command["args"][:0] = ["--import", bootstrap.as_uri()]
        file.write_text(json.dumps(config), encoding="utf-8")
    return copy


def exercise_hosts(server, root, market, preflight):
    project = root / "project"
    server.project = project
    server.expected = ExpectedReply(None)
    server.review_hits = {"messages": threading.Event(), "responses": threading.Event()}
    server.review_title = "Check " + secrets.token_hex(8)
    server.marker = "fixture-" + secrets.token_hex(12)
    server.preflight = preflight
    server.claude_profile = threading.Event()
    server.received = threading.Event()
    for name in [".codex", ".claude", "project"]:
        (root / name).mkdir()
    url = f"http://127.0.0.1:{server.server_port}"
    env = dict(PATH=os.environ["PATH"], HOME=str(root), CODEX_HOME=str(root / ".codex"),
               MUEJEJE_HOME=str(root / "state"), OPENAI_BASE_URL=url + "/v1", OPENAI_API_KEY="local-only",
               CLAUDE_CONFIG_DIR=str(root / ".claude"), ANTHROPIC_API_KEY="local-only", ANTHROPIC_BASE_URL=url,
               HTTPS_PROXY="http://127.0.0.1:1", HTTP_PROXY="http://127.0.0.1:1", NO_PROXY="127.0.0.1,localhost",
               CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1", ENABLE_TOOL_SEARCH="false")
    if os.name == "nt":
        for name in ("SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "ProgramFiles", "ProgramData"):
            if name in os.environ:
                env[name] = os.environ[name]
        for name in ("TEMP", "APPDATA", "LOCALAPPDATA"):
            (root / name).mkdir()
            env[name] = str(root / name)
        env.update(USERPROFILE=str(root), TMP=env["TEMP"])
    marker = root / ".codex/skills" / server.marker
    marker.mkdir(parents=True)
    (marker / "SKILL.md").write_text(f"---\nname: {server.marker}\ndescription: Disposable fixture marker.\n---\nNo actions.\n")
    settings = {key: env[key] for key in ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"]}
    (root / ".claude/settings.json").write_text(json.dumps({"env": settings}))
    (root / ".codex/config.toml").write_text(f'''model = "gpt-5"
model_provider = "local_stub"
[model_providers.local_stub]
name = "Local stub"
base_url = "{url}/v1"
wire_api = "responses"
supports_websockets = false
''')

    def run(*args, prompt=None):
        subprocess.run(args, env=env, cwd=project, text=True, input=prompt, check=True, timeout=100,
                       encoding="utf-8", stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    plugin = market / "plugins/agents-muejeje"
    run("git", "init", "-q")
    run("git", "-c", "user.name=Fixture", "-c", "user.email=test@example.org", "commit", "-q", "--allow-empty", "-m", "base")
    (project / "sample.txt").write_text("local test subject\n")
    run("claude", "plugin", "validate", "--strict", str(plugin))
    market = isolate_plugin(root, market, env)
    plugin = market / "plugins/agents-muejeje"
    run("codex", "plugin", "marketplace", "add", str(market))
    run("codex", "plugin", "add", "agents-muejeje@muejeje")
    with subprocess.Popen(["codex", "app-server"], env=env, cwd=project, text=True, encoding="utf-8", stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        watchdog = threading.Timer(240, proc.kill)
        watchdog.start()
        try:
            exercise_codex(proc, project, server, preflight)
        finally:
            proc.stdin.close()
            try:
                proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                proc.kill()
            watchdog.cancel()
    server.expected = ExpectedReply("responses")
    server.received.clear()
    server.claude_profile.clear()
    run("claude", "--plugin-dir", str(plugin), "--print", "--verbose", "--output-format", "stream-json",
        "--max-turns", "3", "--allowedTools", "mcp__plugin_agents-muejeje_muejeje__capabilities",
        "mcp__plugin_agents-muejeje_muejeje__delegate",
        prompt="Ask the local fixture to return LOCAL-TEST.")
    require(server.claude_profile.is_set(), "Claude host did not confirm the disposable Codex profile")
    print("Confirmed the child profile from Claude Code")
    if preflight:
        return
    require(server.received.is_set(), "Claude did not receive the delegated answer and job ID")
    print("Claude received the delegated Codex response and job ID")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("marketplace", type=Path)
    parser.add_argument("--preflight", action="store_true", help="Verify profile isolation without sending any goals")
    args = parser.parse_args()
    with TemporaryDirectory(prefix="mue-hosts-") as directory, ThreadingHTTPServer(("127.0.0.1", 0), ModelFixture) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            exercise_hosts(srv, Path(directory).resolve(), args.marketplace.resolve(strict=True), args.preflight)
        finally:
            srv.shutdown()
