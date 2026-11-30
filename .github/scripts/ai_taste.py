"""영화 기록을 Gemini에게 보내 예상 별점, 연도별 취향 리포트, 추천을 만들어 ai.json으로 저장합니다.

- API 키는 GitHub Secrets(GEMINI_API_KEY)에서만 받습니다. 브라우저로는 키가 나가지 않습니다.
- 기록이 지난번과 같으면 Gemini를 부르지 않습니다. 강제로 다시 만들려면 FORCE=1.
- AI가 쓴 값은 여기서 형식과 범위를 다시 검사한 뒤에만 저장합니다.
- 추천은 TMDB에서 실제로 찾은 작품만 남깁니다.

사용법: python3 ai_taste.py 저장할/ai.json
"""
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from backup_movies import fetch_all  # noqa: E402

PROMPT_VERSION = 1
MODEL = os.environ.get("GEMINI_MODEL", "").strip() or "gemini-3.8-flash"
GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
# 사이트 화면 코드에도 들어 있는 공개 TMDB 키 (README의 '보안' 참고)
TMDB_KEY = os.environ.get("TMDB_API_KEY", "").strip() or "e278ce0c0cebe5a0bc50bbb80474f592"
FORCE = os.environ.get("FORCE", "").lower() in ("1", "true", "yes")
KST = timezone(timedelta(hours=9))
MAX_RECS = 8

SYSTEM = """너는 한 사람의 개인 영화 기록 사이트에 들어갈 '취향 분석'을 쓰는 영화 평론가다.
입력 JSON에는 이 사람이 본 영화(회차별 날짜·별점·한줄평), 보고 싶은 영화 목록, 그리고 코드로 미리 계산한 연도별 사실(facts)이 있다.
별점은 0.5~5.0, 0.5 단위다. public_rating은 TMDB 사용자 평균을 5점 만점으로 바꾼 값이다(없으면 null).

규칙
- 숫자(편수, 평균, 차이)는 facts에 있는 값만 쓴다. 직접 계산하거나 지어내지 않는다.
- 한줄평에 쓴 표현과 별점 패턴을 근거로 삼는다. 근거 없는 성격 판단이나 사생활 추측은 하지 않는다.
- 문장은 자연스러운 한국어 존댓말(~요/~습니다 중 하나로 통일), 과장된 칭찬 없이 담백하게.
- predictions: watchlist의 모든 id에 대해 예상 별점과 이유(1~2문장, 120자 이내)를 쓴다. 이유에는 비슷하게 본 영화 제목을 들면 좋다.
- reports: years에 있는 모든 연도마다 하나씩. headline은 25자 이내 한 줄, summary는 2~4문장, points는 3~5개 짧은 관찰(각 80자 이내).
- recommendations: 이 사람이 아직 기록하지 않은(본 영화와 watchlist 어디에도 없는) 실제 영화나 시리즈 12개. 제목은 한국 개봉 제목(title)과 원제(original_title), 개봉 연도를 정확히. 이유는 1~2문장.
"""

SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "predictions": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {
            "id": {"type": "STRING"}, "rating": {"type": "NUMBER"}, "reason": {"type": "STRING"}},
            "required": ["id", "rating", "reason"]}},
        "reports": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {
            "year": {"type": "STRING"}, "headline": {"type": "STRING"}, "summary": {"type": "STRING"},
            "points": {"type": "ARRAY", "items": {"type": "STRING"}}},
            "required": ["year", "headline", "summary", "points"]}},
        "recommendations": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {
            "title": {"type": "STRING"}, "original_title": {"type": "STRING"}, "year": {"type": "INTEGER"},
            "media_type": {"type": "STRING", "enum": ["movie", "tv"]},
            "rating": {"type": "NUMBER"}, "reason": {"type": "STRING"}},
            "required": ["title", "original_title", "year", "media_type", "rating", "reason"]}},
    },
    "required": ["predictions", "reports", "recommendations"],
}


# ---------- 기록 정리 ----------
def num(v):
    try:
        f = float(v)
        return f if f == f else 0.0
    except (TypeError, ValueError):
        return 0.0


def clean_memo(s):
    return re.sub(r"#추천", "", str(s or "")).strip()


def viewings(m):
    first = {"date": m.get("watchDate") or "", "rating": num(m.get("originalRating", m.get("rating"))), "memo": clean_memo(m.get("memo")), "first": True}
    again = [{"date": r.get("date") or "", "rating": num(r.get("rating")), "memo": clean_memo(r.get("memo")), "first": False}
             for r in (m.get("rewatches") or []) if isinstance(r, dict)]
    return sorted([first, *again], key=lambda v: v["date"])


def is_watchlist(m):
    return m.get("status") == "watchlist"


def build_input(docs):
    """Gemini에 보낼 기록. 해시도 이걸로 만들므로 TMDB처럼 매일 바뀌는 값은 넣지 않는다."""
    watched, wish = [], []
    for m in sorted(docs, key=lambda d: d["id"]):
        base = {"id": m["id"], "title": m.get("title"), "year": m.get("year"), "director": m.get("director"),
                "genre": m.get("genre"), "region": m.get("region"), "media_type": m.get("media_type") or "movie",
                "tmdb_id": m.get("tmdb_id")}
        if is_watchlist(m):
            wish.append(base)
        else:
            base["viewings"] = [{k: v[k] for k in ("date", "rating", "memo")} for v in viewings(m)]
            watched.append(base)
    return {"watched": watched, "watchlist": wish}


def source_hash(data):
    raw = json.dumps({"v": PROMPT_VERSION, "model": MODEL, "data": data}, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


# ---------- TMDB ----------
def tmdb(path, **params):
    params["api_key"] = TMDB_KEY
    url = f"https://api.themoviedb.org/3/{path}?{urllib.parse.urlencode(params)}"
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=30) as res:
                return json.load(res)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            time.sleep(1 + attempt)
        except (urllib.error.URLError, TimeoutError, OSError, ValueError):
            time.sleep(1 + attempt)
    return None


def public_rating(item):
    if not item.get("tmdb_id"):
        return None
    j = tmdb(f"{'tv' if item['media_type'] == 'tv' else 'movie'}/{item['tmdb_id']}")
    if not j or not j.get("vote_count") or j["vote_count"] < 20:
        return None
    return round(j["vote_average"] / 2, 2)


def year_of(j):
    d = j.get("release_date") or j.get("first_air_date") or ""
    return int(d[:4]) if d[:4].isdigit() else None


def find_on_tmdb(rec):
    """AI가 말한 작품을 TMDB에서 찾는다. 연도가 1년 넘게 어긋나면 다른 작품으로 본다."""
    kind = rec["media_type"]
    for query in dict.fromkeys(q for q in (rec.get("original_title"), rec.get("title")) if q):
        for lang in ("ko-KR", "en-US"):
            j = tmdb(f"search/{kind}", query=query, language=lang)
            for r in (j or {}).get("results", [])[:5]:
                y = year_of(r)
                if y and abs(y - rec["year"]) <= 1:
                    return r
    return None


# ---------- 미리 계산하는 사실 ----------
def year_facts(data, public):
    by_year = defaultdict(list)
    for m in data["watched"]:
        for v in m["viewings"]:
            if v["date"][:4].isdigit():
                by_year[v["date"][:4]].append((m, v))
    facts = {}
    for year, rows in sorted(by_year.items()):
        ratings = [v["rating"] for _, v in rows]
        gaps = [(v["rating"] - public[m["id"]], m["title"], v["rating"], public[m["id"]])
                for m, v in rows if public.get(m["id"]) is not None]
        genre = defaultdict(list)
        for m, v in rows:
            for g in {s.strip() for s in re.split(r"[/,]", str(m.get("genre") or "")) if s.strip()} or {"기타"}:
                genre[g].append(v["rating"])
        facts[year] = {
            "viewings": len(rows),
            "films": len({m["id"] for m, _ in rows}),
            "my_avg": round(sum(ratings) / len(ratings), 2),
            "public_avg": round(sum(g[3] for g in gaps) / len(gaps), 2) if gaps else None,
            "avg_gap_vs_public": round(sum(g[0] for g in gaps) / len(gaps), 2) if gaps else None,
            "rated_higher_than_public": [{"title": t, "mine": r, "public": p} for g, t, r, p in sorted(gaps, reverse=True)[:3] if g > 0],
            "rated_lower_than_public": [{"title": t, "mine": r, "public": p} for g, t, r, p in sorted(gaps)[:3] if g < 0],
            "genre_avg": {g: {"count": len(v), "avg": round(sum(v) / len(v), 2)} for g, v in sorted(genre.items(), key=lambda x: -len(x[1]))[:8]},
            "five_stars": sorted({m["title"] for m, v in rows if v["rating"] == 5}),
        }
    return facts


# ---------- Gemini ----------
def ask_gemini(payload):
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{urllib.parse.quote(MODEL)}:generateContent"
    config = {"responseMimeType": "application/json", "responseSchema": SCHEMA, "temperature": 0.6,
              # 오래 생각하면 몇 분씩 걸린다. 분석 글에는 얕은 생각으로 충분하다.
              "thinkingConfig": {"thinkingLevel": "low"}}
    last = None
    attempt = 0
    while attempt < 3:
        body = {
            "systemInstruction": {"parts": [{"text": SYSTEM}]},
            "contents": [{"role": "user", "parts": [{"text": json.dumps(payload, ensure_ascii=False)}]}],
            "generationConfig": config,
        }
        req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), method="POST",
                                     headers={"Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY})
        started = time.time()
        try:
            with urllib.request.urlopen(req, timeout=300) as res:
                out = json.load(res)
            print(f"Gemini 응답 {time.time() - started:.0f}초")
            parts = out["candidates"][0]["content"]["parts"]
            return json.loads("".join(p.get("text", "") for p in parts if not p.get("thought")))
        except urllib.error.HTTPError as e:
            # 오류 본문에 키가 섞여 나오지 않도록 상태 코드와 메시지만 남긴다
            try:
                msg = json.load(e).get("error", {}).get("message", "")
            except Exception:
                msg = ""
            last = f"HTTP {e.code} {msg}".strip()
            if e.code == 400 and "thinking" in msg.lower() and "thinkingConfig" in config:
                print("이 모델은 thinkingLevel 설정을 받지 않아 빼고 다시 보냅니다.")
                config = {k: v for k, v in config.items() if k != "thinkingConfig"}
                continue
            if e.code in (400, 401, 403, 404):
                break
        except (urllib.error.URLError, TimeoutError, OSError, KeyError, IndexError, ValueError) as e:
            last = f"{type(e).__name__} ({time.time() - started:.0f}초)"
        print(f"Gemini 호출 {attempt + 1}번째 실패: {last}")
        attempt += 1
        time.sleep(5 * attempt)
    sys.exit(f"Gemini 호출 실패: {last}")


# ---------- AI 결과 검사 ----------
def text(v, limit):
    s = re.sub(r"\s+", " ", str(v or "")).strip()
    return s if len(s) <= limit else s[: limit - 1].rstrip() + "…"


def star(v):
    r = round(num(v) * 2) / 2
    return min(5.0, max(0.5, r))


def validate(raw, data, known_tmdb):
    wish_ids = {m["id"] for m in data["watchlist"]}
    years = {v["date"][:4] for m in data["watched"] for v in m["viewings"] if v["date"][:4].isdigit()}

    predictions = {}
    for p in raw.get("predictions") or []:
        if isinstance(p, dict) and p.get("id") in wish_ids and p["id"] not in predictions:
            predictions[p["id"]] = {"rating": star(p.get("rating")), "reason": text(p.get("reason"), 160)}

    reports = {}
    for r in raw.get("reports") or []:
        y = str((r or {}).get("year", ""))[:4]
        if y in years and y not in reports:
            reports[y] = {"headline": text(r.get("headline"), 40), "summary": text(r.get("summary"), 600),
                          "points": [text(x, 120) for x in (r.get("points") or [])[:5] if str(x).strip()]}

    recs, seen = [], set(known_tmdb)
    for r in raw.get("recommendations") or []:
        if len(recs) >= MAX_RECS:
            break
        if not isinstance(r, dict) or r.get("media_type") not in ("movie", "tv"):
            continue
        try:
            r["year"] = int(r.get("year"))
        except (TypeError, ValueError):
            continue
        hit = find_on_tmdb(r)
        if not hit:
            print(f"  TMDB에서 못 찾아 뺌: {r.get('title')} ({r.get('year')})")
            continue
        key = (r["media_type"], hit["id"])
        if key in seen:
            continue
        seen.add(key)
        recs.append({"tmdb_id": hit["id"], "media_type": r["media_type"],
                     "title": text(hit.get("title") or hit.get("name") or r.get("title"), 80),
                     "year": year_of(hit), "poster_path": hit.get("poster_path"),
                     "rating": star(r.get("rating")), "reason": text(r.get("reason"), 160)})
    return predictions, reports, recs


def main(path):
    docs = fetch_all()
    if not docs:
        sys.exit("기록을 하나도 받지 못해 멈춥니다.")
    data = build_input(docs)
    digest = source_hash(data)

    try:
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
    except (OSError, ValueError):
        old = {}
    if old.get("source_hash") == digest and not FORCE:
        print("기록이 지난번과 같아서 새로 만들지 않습니다.")
        return
    if not GEMINI_KEY:
        sys.exit("GEMINI_API_KEY 시크릿이 없습니다. 저장소 Settings > Secrets and variables > Actions에 등록해 주세요.")

    print(f"본 영화 {len(data['watched'])}편, 보고 싶은 영화 {len(data['watchlist'])}편으로 분석합니다. 모델: {MODEL}")
    public = {m["id"]: public_rating(m) for m in data["watched"] + data["watchlist"]}
    facts = year_facts(data, public)
    payload = {
        "years": sorted(facts),
        "facts": facts,
        "watched": [{**{k: m[k] for k in ("id", "title", "year", "director", "genre", "region", "media_type")},
                     "public_rating": public.get(m["id"]), "viewings": m["viewings"]} for m in data["watched"]],
        "watchlist": [{**{k: m[k] for k in ("id", "title", "year", "director", "genre", "region", "media_type")},
                       "public_rating": public.get(m["id"])} for m in data["watchlist"]],
    }
    raw = ask_gemini(payload)
    known = {(m["media_type"], int(m["tmdb_id"])) for m in data["watched"] + data["watchlist"] if m.get("tmdb_id")}
    predictions, reports, recs = validate(raw, data, known)
    if not reports and not predictions and not recs:
        sys.exit("AI 결과에서 쓸 수 있는 내용이 없어 저장하지 않습니다.")

    out = {"generated_at": datetime.now(KST).isoformat(timespec="minutes"), "model": MODEL,
           "source_hash": digest, "predictions": predictions, "reports": reports, "recommendations": recs}
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2, sort_keys=True)
        f.write("\n")
    print(f"예상 별점 {len(predictions)}개, 리포트 {len(reports)}개, 추천 {len(recs)}개 저장")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "ai.json")
