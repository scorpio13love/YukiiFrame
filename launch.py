"""Open the studio, reusing a running instance on the default port."""
import json
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path

URL = "http://127.0.0.1:7821/"


def online():
    try:
        local = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with local.open(URL + "api/jobs", timeout=1) as response:
            return response.headers.get("X-YukiiFrame") == "1" and "jobs" in json.load(response)
    except (OSError, ValueError):
        return False


def main():
    if online():
        webbrowser.open(URL)
        return
    with subprocess.Popen([sys.executable, str(Path(__file__).with_name("server.py"))]) as server:
        try:
            for _ in range(120):
                if server.poll() is not None:
                    return server.returncode
                if online():
                    webbrowser.open(URL)
                    return server.wait()
                time.sleep(.25)
            print("Startup timed out. Check port 7821 and the model directories.")
            return 1
        except KeyboardInterrupt:
            pass
        finally:
            if server.poll() is None:
                server.terminate()


if __name__ == "__main__":
    sys.exit(main())
