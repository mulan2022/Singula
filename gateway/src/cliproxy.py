"""Start the installed Windows console and its local service, never an OAuth helper."""
import json
import msvcrt
from pathlib import Path
import subprocess
import sys
import time
from urllib.parse import urlsplit


def panel_running(control):
    for proc in control.psutil.process_iter(['name']):
        if (proc.info['name'] or '').lower() not in ('python.exe', 'pythonw.exe'):
            continue
        try:
            args = proc.cmdline()[1:]
            if any(Path(arg) == control.HOME / 'control.py' for arg in args) or (
                    'control.py' in args and Path(proc.cwd()) == control.HOME):
                return True
        except (control.psutil.Error, OSError):
            continue
    return False


def start_panel(control):
    if panel_running(control):
        return True
    pythonw = Path(sys.executable).with_name('pythonw.exe')
    child = subprocess.Popen([str(pythonw), str(control.HOME / 'control.py')],
                             cwd=control.HOME, stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             creationflags=subprocess.CREATE_NO_WINDOW)
    return child.poll() is None


def listener(control):
    port = urlsplit(control.LOCAL).port
    owners = {conn.pid for conn in control.psutil.net_connections(kind='tcp4')
              if conn.status == 'LISTEN' and conn.laddr.port == port
              and conn.laddr.ip in ('127.0.0.1', '0.0.0.0')}
    servers = {proc.pid for proc in control.processes()}
    if owners:
        return 'ours' if owners <= servers else 'port'
    return 'starting' if servers else 'stopped'


def ensure(control, show_panel):
    result = {}
    state = listener(control)
    if state == 'port':
        return {'error': 'port'}
    if show_panel:
        result['panel'] = panel_running(control)
    if state == 'stopped':
        control.launch()
        result['started'] = True
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        state = listener(control)
        if state == 'port':
            return {'error': 'port'}
        if state == 'ours':
            try:
                control.models(control.LOCAL, control.key())
                result['ready'] = True
            except Exception:
                pass
            break
        time.sleep(.2)
    if show_panel and not result['panel']:
        try:
            result['panel'] = start_panel(control)
        except OSError:
            result['panel'] = False
    return result


if __name__ == '__main__':
    home = Path(sys.argv[1]).resolve(strict=True)
    if not (home / 'control.py').is_file():
        sys.exit(1)
    sys.path.insert(0, str(home))
    import control
    # Serialize simultaneous double-clicks, including launches from another checkout.
    with (home / '.gateway-start.lock').open('a+b') as lock:
        lock.seek(0)
        msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        print(json.dumps(ensure(control, '--panel' in sys.argv[2:])))
