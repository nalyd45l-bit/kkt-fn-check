"""Local registry checker. Run python3 server.py and open http://127.0.0.1:8080/."""
import argparse
import json
import re
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen

PUBLIC = Path(__file__).resolve().parent / "public"
ORIGIN = "https://check.horoalt.tech"
FNS = "https://kkt-online.nalog.ru/lkip.html"
PATHS = {"fn": "/api/check/fn", "kkt": "/api/check/kkt/stream"}
MAX_RECORD = 1024 * 1024


class Failure(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, allow_nan=False).encode("utf-8")


def record(data):
    if len(data) > MAX_RECORD:
        raise Failure(502, "Слишком большой ответ источника.")
    try:
        obj = json.loads(data)
    except (ValueError, UnicodeError) as exc:
        raise Failure(502, "Источник вернул некорректный JSON.") from exc
    if not isinstance(obj, dict):
        raise Failure(502, "Неизвестный формат ответа источника.")
    return obj


def open_source(req):
    try:
        return urlopen(req, timeout=30)
    except HTTPError as exc:
        status = exc.code
        exc.close()
        if status == 429:
            raise Failure(429, "Слишком много запросов, подождите минуту.") from exc
        if status == 400:
            raise Failure(400, "Источник отклонил номер.") from exc
        raise Failure(502, f"Источник вернул HTTP {status}.") from exc
    except (URLError, OSError) as exc:
        raise Failure(503, "Нет связи с источником.") from exc


def registry(kind, serial):
    return open_source(Request(ORIGIN + PATHS[kind], data=encode({"factory_number": serial}),
                               headers={"Content-Type": "application/json"}))


def events(response):
    while line := response.readline(MAX_RECORD + 1):
        if not line.strip():
            continue
        obj = record(line)
        typ = obj.get("type")
        if typ == "error":
            raise Failure(502, "Источник не завершил проверку ККТ.")
        if typ == "probe" and isinstance(obj.get("model"), str):
            yield obj
        elif typ == "result" and isinstance(obj.get("payload"), dict):
            yield obj
            return
        else:
            raise Failure(502, "Неизвестный формат события источника.")
    raise Failure(502, "Источник прервал проверку до получения результата.")


def summarize(kind, serial, data, attempts):
    result = dict(serial=serial, details=data, attempts=attempts)
    if data.get("is_api_error") is True or (data.get("failed_probes") and not data.get("found")):
        return dict(result, status="unknown", message="Источник не подтвердил результат.")
    if data.get("found") is False:
        return dict(result, status="not_found", message="Не найдено в реестре.")
    if data.get("found") is not True:
        raise Failure(502, "В ответе отсутствует признак результата.")
    if kind == "fn":
        item = data.get("data")
        if not isinstance(item, dict) or not item:
            raise Failure(502, "В ответе отсутствует карточка ФН.")
        model = (item.get("model") or {}).get("name")
        return dict(result, model=model, status="found",
                    message=item.get("statusName") or "Найдено в реестре.")
    if not isinstance(data.get("results"), list) or not data["results"]:
        raise Failure(502, "В ответе отсутствуют карточки ККТ.")
    return dict(result, status="found", message="Найдено в реестре.")


def check_model(serial, model):
    params = urlencode({"query": "/fn/model/check", "factory_number": serial, "model_code": model})
    with open_source(Request(FNS + "?" + params, headers={"Accept": "application/json",
                     "X-Requested-With": "XMLHttpRequest"})) as response:
        data = record(response.read(MAX_RECORD + 1))
    # This endpoint's numeric code is not a verified registration-status contract.
    message = data.get("check_result")
    if not isinstance(message, str) or not message.strip():
        raise Failure(502, "Ответ ФНС не содержит текста результата.")
    return dict(serial=serial, model=model, status="unknown", message=message, details=data)


class Handler(SimpleHTTPRequestHandler):
    def json_reply(self, status, obj):
        body = encode(obj)
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if urlsplit(self.path).path == "/classic":
            self.path = "/index.html"
        super().do_GET()

    def do_POST(self):
        self.streaming = False
        try:
            self.check()
        except (Failure, OSError) as exc:
            if isinstance(exc, (BrokenPipeError, ConnectionResetError)):
                return
            status = exc.status if isinstance(exc, Failure) else 503
            message = str(exc) if isinstance(exc, Failure) else "Связь с источником прервана."
            try:
                if self.streaming:
                    self.write_event({"type": "error", "error": message})
                else:
                    self.json_reply(status, {"status": "invalid" if status == 400 else "error",
                                             "message": message, "error": message})
            except (BrokenPipeError, ConnectionResetError):
                return

    def write_event(self, obj):
        self.wfile.write(encode(obj) + b"\n")
        self.wfile.flush()

    def check(self):
        path = urlsplit(self.path).path
        if path not in (*PATHS.values(), "/api/check", "/api/check/kkt"):
            raise Failure(404, "Неизвестный адрес.")
        if self.headers.get_content_type() != "application/json":
            raise Failure(415, "Требуется application/json.")
        length = self.headers.get("Content-Length", "")
        if not length.isdecimal() or len(length) > 5 or int(length) > 4096:
            raise Failure(413, "Недопустимый размер запроса.")
        try:
            body = json.loads(self.rfile.read(int(length)))
        except (ValueError, UnicodeError) as exc:
            raise Failure(400, "Некорректный JSON.") from exc
        if not isinstance(body, dict):
            raise Failure(400, "Ожидается объект JSON.")
        normalized = path == "/api/check"
        kind = body.get("kind") if normalized else ("fn" if path == PATHS["fn"] else "kkt")
        serial = body.get("serial" if normalized else "factory_number")
        if kind not in ("fn", "kkt") or not isinstance(serial, str) or not re.fullmatch(r"[0-9]{1,50}", serial):
            raise Failure(400, "Укажите тип устройства и заводской номер из 1–50 цифр.")
        model = body.get("model")
        if model is not None:
            if not normalized or kind != "fn" or not isinstance(model, str) or not re.fullmatch(r"[0-9]{4}", model):
                raise Failure(400, "Код модели ФН должен содержать четыре цифры.")
            self.json_reply(200, check_model(serial, model))
            return
        if path == "/api/check/kkt":
            with open_source(Request(ORIGIN + path, data=encode({"factory_number": serial}),
                                     headers={"Content-Type": "application/json"})) as response:
                payload = record(response.read(MAX_RECORD + 1))
                summarize(kind, serial, payload, [])
                self.json_reply(200, payload)
            return
        with registry(kind, serial) as response:
            if kind == "fn":
                payload = record(response.read(MAX_RECORD + 1))
                result = summarize(kind, serial, payload, [])
                self.json_reply(200, result if normalized else payload)
                return
            if not normalized:
                self.send_response(200)
                self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.streaming = True
            attempts = []
            for event in events(response):
                if event["type"] == "probe":
                    attempts.append({"model": event["model"], "hit": event.get("hit")})
                else:
                    result = summarize(kind, serial, event["payload"], attempts)
                if not normalized:
                    self.write_event(event)
            if normalized:
                self.json_reply(200, result)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8080)
    args = parser.parse_args()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), partial(Handler, directory=str(PUBLIC)))
    print(f"http://127.0.0.1:{args.port}/", flush=True)
    server.serve_forever()
