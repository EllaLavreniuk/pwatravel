import base64
import json
import os
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import serialization
from py_vapid import Vapid
from pywebpush import WebPushException, webpush

BASE_DIR = Path(__file__).resolve().parent
PORT = int(os.environ.get("PORT", 8084))
VAPID_FILE = BASE_DIR / "vapid_private.pem"
SUBS_FILE = BASE_DIR / "subskrypcje.json"
TRIPS_FILE = BASE_DIR / "podroze.json"
VAPID_EMAIL = "mailto:pwatravel@example.com"
UKRYTE_PLIKI = {
    "vapid_private.pem",
    "subskrypcje.json",
    "podroze.json",
    "server.py",
    "requirements.txt",
    ".gitignore",
}

BLOKADA_PLIKU = threading.Lock()


def wczytaj_lub_utworz_vapid():
    if VAPID_FILE.exists():
        vapid = Vapid.from_file(str(VAPID_FILE))
    else:
        vapid = Vapid()
        vapid.generate_keys()
        vapid.save_key(str(VAPID_FILE))
        print("[VAPID] Wygenerowano nową parę kluczy w vapid_private.pem")

    surowy_klucz = vapid.public_key.public_bytes(
        serialization.Encoding.X962,
        serialization.PublicFormat.UncompressedPoint,
    )
    return base64.urlsafe_b64encode(surowy_klucz).rstrip(b"=").decode("ascii")


def wczytaj_json_liste(plik):
    if not plik.exists():
        return []
    try:
        return json.loads(plik.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return []


def zapisz_json_liste(plik, lista):
    plik.write_text(
        json.dumps(lista, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


VAPID_PUBLIC_KEY = wczytaj_lub_utworz_vapid()


class PWATravelHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".webmanifest": "application/manifest+json; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".js": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def end_headers(self):
        if not self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def wyslij_json(self, kod, dane):
        body = json.dumps(dane, ensure_ascii=False).encode("utf-8")
        self.send_response(kod)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def odczytaj_json(self):
        dlugosc = int(self.headers.get("Content-Length", "0"))
        if dlugosc == 0:
            return {}
        return json.loads(self.rfile.read(dlugosc).decode("utf-8"))

    def do_GET(self):
        sciezka = urlsplit(self.path).path

        if sciezka == "/api/klucz-publiczny":
            return self.wyslij_json(200, {"klucz": VAPID_PUBLIC_KEY})

        if sciezka == "/api/podroze":
            with BLOKADA_PLIKU:
                podroze = wczytaj_json_liste(TRIPS_FILE)
            return self.wyslij_json(200, podroze)

        if os.path.basename(sciezka) in UKRYTE_PLIKI:
            self.send_error(403, "Dostęp zabroniony")
            return

        return super().do_GET()

    def do_POST(self):
        sciezka = urlsplit(self.path).path

        if sciezka == "/api/podroze":
            wpis = self.odczytaj_json()
            if not wpis.get("name") or not wpis.get("notes"):
                return self.wyslij_json(400, {"blad": "Brak nazwy lub notatek"})

            nowy = {
                "id": wpis.get("id"),
                "name": wpis["name"],
                "notes": wpis["notes"],
                "completed": bool(wpis.get("completed", False)),
            }

            with BLOKADA_PLIKU:
                podroze = wczytaj_json_liste(TRIPS_FILE)
                if not any(str(p.get("id")) == str(nowy["id"]) for p in podroze):
                    podroze.append(nowy)
                    zapisz_json_liste(TRIPS_FILE, podroze)
                    print(f"[PODROZE] Dodano: {nowy['name']} (razem: {len(podroze)})")

            return self.wyslij_json(201, nowy)

        if sciezka == "/api/subskrypcje":
            sub = self.odczytaj_json()
            endpoint = sub.get("endpoint")
            if not endpoint:
                return self.wyslij_json(400, {"blad": "Brak pola endpoint"})

            with BLOKADA_PLIKU:
                subs = wczytaj_json_liste(SUBS_FILE)
                if not any(s.get("endpoint") == endpoint for s in subs):
                    subs.append(sub)
                    zapisz_json_liste(SUBS_FILE, subs)
                    print(f"[PUSH] Zapisano nową subskrypcję (razem: {len(subs)})")

            return self.wyslij_json(201, {"ok": True, "liczba": len(subs)})

        if sciezka == "/api/powiadom":
            dane = self.odczytaj_json()
            nadawca = dane.get("nadawcaEndpoint")
            tresc = json.dumps(
                {
                    "tytul": dane.get("tytul", "Dziennik Podróży"),
                    "tresc": dane.get("tresc", "Nowa aktualizacja!"),
                    "url": dane.get("url", "./index.html"),
                    "tag": dane.get("tag", "pwatravel-update"),
                },
                ensure_ascii=False,
            )

            with BLOKADA_PLIKU:
                subs = wczytaj_json_liste(SUBS_FILE)

            wyslano = 0
            do_usuniecia = set()

            for sub in subs:
                try:
                    webpush(
                        subscription_info=sub,
                        data=tresc,
                        vapid_private_key=str(VAPID_FILE),
                        vapid_claims={"sub": VAPID_EMAIL},
                        ttl=600,
                        headers={"Urgency": "normal"},
                    )
                    wyslano += 1
                    print("[PUSH] 201 – wysłano powiadomienie")
                except WebPushException as err:
                    kod = err.response.status_code if err.response is not None else 0
                    print(f"[PUSH] Błąd wysyłki (HTTP {kod}): {err}")
                    if kod in (404, 410):
                        do_usuniecia.add(sub.get("endpoint"))

            if do_usuniecia:
                with BLOKADA_PLIKU:
                    subs = [s for s in wczytaj_json_liste(SUBS_FILE) if s.get("endpoint") not in do_usuniecia]
                    zapisz_json_liste(SUBS_FILE, subs)
                print(f"[PUSH] Usunięto wygasłe subskrypcje: {len(do_usuniecia)}")

            return self.wyslij_json(200, {"wyslano": wyslano, "usunieto": len(do_usuniecia)})

        self.send_error(404)

    def do_PATCH(self):
        sciezka = urlsplit(self.path).path

        if sciezka == "/api/podroze":
            dane = self.odczytaj_json()
            entry_id = dane.get("id")
            completed = bool(dane.get("completed", False))

            with BLOKADA_PLIKU:
                podroze = wczytaj_json_liste(TRIPS_FILE)
                znaleziono = False
                for wpis in podroze:
                    if str(wpis.get("id")) == str(entry_id):
                        wpis["completed"] = completed
                        znaleziono = True
                        break
                if znaleziono:
                    zapisz_json_liste(TRIPS_FILE, podroze)
                    print(f"[PODROZE] Zmieniono status ID {entry_id} -> completed={completed}")

            return self.wyslij_json(200, {"ok": znaleziono})

        self.send_error(404)

    def do_DELETE(self):
        sciezka = urlsplit(self.path).path

        if sciezka == "/api/subskrypcje":
            dane = self.odczytaj_json()
            endpoint = dane.get("endpoint")
            with BLOKADA_PLIKU:
                subs = wczytaj_json_liste(SUBS_FILE)
                nowe = [s for s in subs if s.get("endpoint") != endpoint]
                zapisz_json_liste(SUBS_FILE, nowe)
            print(f"[PUSH] Usunięto subskrypcję (pozostało: {len(nowe)})")
            return self.wyslij_json(200, {"ok": True, "liczba": len(nowe)})

        self.send_error(404)


if __name__ == "__main__":
    print(f"Serwer PWATravel działa na http://0.0.0.0:{PORT}")
    ThreadingHTTPServer(("0.0.0.0", PORT), PWATravelHandler).serve_forever()