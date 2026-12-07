# Mock OpenAI-compatible endpoint with scripted answers for tests.
import json, http.server, re
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['content-length'])))
        sysmsg = body['messages'][0]['content']; user = body['messages'][-1]['content']
        if 'one command at a time' in sysmsg:
            steps = len(re.findall(r'^Step \d+:', user, re.M))
            if steps == 0: out = {"thought": "First I'll look at the containers.", "command": "docker ps -a", "risky": False}
            elif steps == 1: out = {"thought": "old-worker crashed; remove it.", "command": "docker rm -f old-worker", "risky": True}
            else: out = {"done": True, "summary": "Removed the crashed old-worker container. n8n and clinic-token are running."}
            text = json.dumps(out)
        elif 'fix errors' in sysmsg:
            text = json.dumps({"problem": "Mock AI diagnosis.", "steps": [{"explain": "check", "command": "echo mock-fix"}], "note": ""})
        elif 'session logs' in sysmsg:
            text = "- Checked containers\n- Deployed clinic-token"
        else:
            text = "echo mock"
        res = json.dumps({"choices": [{"message": {"content": text}}]}).encode()
        self.send_response(200); self.send_header('content-type', 'application/json'); self.send_header('content-length', str(len(res))); self.end_headers(); self.wfile.write(res)
http.server.ThreadingHTTPServer(('127.0.0.1', 9911), H).serve_forever()
