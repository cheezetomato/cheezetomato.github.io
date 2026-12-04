"""영화 기록을 Gemini에게 보내 Watchlist 예상 별점과 추천을 만들어 ai.json으로 저장합니다.

- API 키는 GitHub Secrets(GEMINI_API_KEY)에서만 받습니다. 브라우저로는 키가 나가지 않습니다.
- 본 영화 기록이 그대로면 추천은 다시 만들지 않습니다. 보고 싶은 영화만 늘었다면
  빠진 예상 별점만 가볍게 따로 묻고, 추천에서 담은 작품은 추천 때 매긴 별점을 그대로 씁니다.
  강제로 전부 다시 만들려면 FORCE=1.
- 추천은 최대 30편을 모아 두고, 사이트는 그중 아직 담지 않은 12편을 보여 줍니다.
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

PROMPT_VERSION = 5
MODEL = os.environ.get("GEMINI_MODEL", "").strip() or "gemini-4-hydrogen"
GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
# 사이트 화면 코드에도 들어 있는 공개 TMDB 키 (README의 '보안' 참고)
TMDB_KEY = os.environ.get("TMDB_API_KEY", "").strip() or "e278ce0c0cebe5a0bc50bbb80474f592"
FORCE = os.environ.get("FORCE", "").lower() in ("1", "true", "yes")
KST = timezone(timedelta(hours=9))
MAX_RECS = 30   # 모아 두는 추천 수 (화면에는 12편씩)

SYSTEM = """너는 한 사람의 개인 영화 기록 사이트에 들어갈 '취향 분석'을 쓰는 영화 평론가다.
입력 JSON에는 이 사람이 본 영화(회차별 날짜·별점·한줄평), 보고 싶은 영화 목록, 그리고 코드로 미리 계산한 연도별 사실(facts)이 있다.
별점은 0.5~5.0, 0.5 단위다. public_rating은 TMDB 사용자 평균을 5점 만점으로 바꾼 값이다(없으면 null).

규칙
- 숫자(편수, 평균, 차이)는 facts에 있는 값만 쓴다. 직접 계산하거나 지어내지 않는다.
- 한줄평에 쓴 표현과 별점 패턴을 근거로 삼는다. 근거 없는 성격 판단이나 사생활 추측은 하지 않는다.
- 문장은 자연스러운 한국어 존댓말(~요/~습니다 중 하나로 통일), 과장된 칭찬 없이 담백하게.
- predictions: watchlist의 모든 id에 대해 예상 별점과 이유(1~2문장, 120자 이내)를 쓴다. 이유에는 비슷하게 본 영화 제목을 들면 좋다.
- recommendations: 이 사람이 아직 기록하지 않은(본 영화와 watchlist 어디에도 없는) 실제 영화나 시리즈 36개. 서로 겹치지 않게 감독·나라·시대를 고루 섞는다. 너무 유명한 작품만 고르지 말고 취향에 맞는 덜 알려진 작품도 섞는다. 제목은 한국 개봉 제목(title)과 원제(original_title), 개봉 연도를 정확히. 이유는 1~2문장.
"""

PREDICT_SYSTEM = """너는 한 사람의 영화 기록을 보고 아직 안 본 영화의 예상 별점을 매기는 영화 평론가다.
입력 JSON에는 이 사람이 본 영화(회차별 날짜·별점·한줄평)와 예상 별점이 필요한 영화(targets)가 있다.
별점은 0.5~5.0, 0.5 단위다. public_rating은 TMDB 사용자 평균을 5점 만점으로 바꾼 값이다(없으면 null).
- predictions: targets의 모든 id에 대해 예상 별점과 이유(1~2문장, 120자 이내)를 쓴다. 이유에는 비슷하게 본 영화 제목을 들면 좋다.
- 한줄평에 쓴 표현과 별점 패턴을 근거로 삼는다. 문장은 담백한 한국어 존댓말로 쓴다.
"""

SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "predictions": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {
            "id": {"type": "STRING"}, "rating": {"type": "NUMBER"}, "reason": {"type": "STRING"}},
            "required": ["id", "rating", "reason"]}},
        "recommendations": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {
            "title": {"type": "STRING"}, "original_title": {"type": "STRING"}, "year": {"type": "INTEGER"},
            "media_type": {"type": "STRING", "enum": ["movie", "tv"]},
            "rating": {"type": "NUMBER"}, "reason": {"type": "STRING"}},
            "required": ["title", "original_title", "year", "media_type", "rating", "reason"]}},
    },
    "required": ["predictions", "recommendations"],
}
PREDICT_SCHEMA = {"type": "OBJECT", "properties": {"predictions": SCHEMA["properties"]["predictions"]}, "required": ["predictions"]}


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


def watched_hash(data):
    """본 영화 기록만으로 만든 해시. 이게 그대로면 추천은 다시 만들 필요가 없다."""
    raw = json.dumps({"v": PROMPT_VERSION, "watched": data["watched"]}, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def tmdb_key(m):
    return (m.get("media_type") or "movie", int(m["tmdb_id"])) if m.get("tmdb_id") else None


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


HANGUL = re.compile(r"[가-힣]")


def korean_title(hit, kind, ai_title):
    """검색 결과 제목이 영어로 나오는 경우가 있어(예: 이창동 '시' → Poetry) 한국어 제목을 다시 확인한다."""
    title = hit.get("title") or hit.get("name") or ""
    if HANGUL.search(title):
        return title
    d = tmdb(f"{kind}/{hit['id']}", language="ko-KR") or {}
    ko = d.get("title") or d.get("name") or ""
    if HANGUL.search(ko):
        return ko
    if (d.get("original_language") or hit.get("original_language")) == "ko":
        orig = d.get("original_title") or d.get("original_name") or hit.get("original_title") or hit.get("original_name")
        if orig:
            return orig
    # 한국어 제목이 TMDB에 없으면 AI가 말한 한국 개봉 제목을 쓰고, 그것도 없으면 그대로 둔다
    return ai_title if ai_title and HANGUL.search(ai_title) else (ko or title)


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
GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta"
BUSY = (429, 500, 502, 503, 504)   # 몰리거나 잠깐 막힌 상태: 기다렸다 다시 하거나 다른 모델로


class GeminiBusy(Exception):
    pass


def gemini_request(method, path, body=None, timeout=60):
    req = urllib.request.Request(f"{GEMINI_BASE}/{path}", method=method,
                                 data=json.dumps(body).encode("utf-8") if body is not None else None,
                                 headers={"Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return json.load(res)


def http_message(e):
    # 오류 본문에 키가 섞여 나오지 않도록 메시지만 꺼낸다
    try:
        return json.load(e).get("error", {}).get("message", "")
    except Exception:
        return ""


def model_candidates():
    """정한 모델(기본 Gemini 4 Hydrogen)을 먼저 쓰고, 막히면 쓸 수 있는 다른 빠른 모델(hydrogen/flash)로 넘어간다."""
    names = []
    try:
        j = gemini_request("GET", "models?pageSize=1000")
        skip = ("image", "tts", "audio", "live", "embedding", "robotics", "computer-use", "native", "preview", "exp")
        for m in j.get("models", []):
            name = m.get("name", "").removeprefix("models/")
            if "generateContent" in m.get("supportedGenerationMethods", []) and ("flash" in name or "hydrogen" in name) and not any(w in name for w in skip):
                names.append(name)
    except Exception as e:
        print(f"모델 목록을 못 받아서 정한 모델만 씁니다: {type(e).__name__}")

    def version(n):
        v = re.search(r"gemini-(\d+(?:\.\d+)?)", n)
        return float(v.group(1)) if v else 0.0
    # 버전 높은 순, 같은 버전이면 정식 먼저 lite 나중
    names.sort(key=lambda n: (-version(n), "lite" in n, n))
    ordered = [MODEL] + [n for n in names if n != MODEL]
    return ordered[:4]


def ask_gemini(payload, system=SYSTEM, schema=SCHEMA):
    """(결과, 실제로 쓴 모델)을 돌려준다. 모두 실패하면 GeminiBusy."""
    user = json.dumps(payload, ensure_ascii=False)
    last = None
    for model in model_candidates():
        config = {"responseMimeType": "application/json", "responseSchema": schema, "temperature": 0.6,
                  # 오래 생각하면 몇 분씩 걸린다. 분석 글에는 얕은 생각으로 충분하다.
                  "thinkingConfig": {"thinkingLevel": "low"}}
        attempt = 0
        while attempt < 2:
            body = {"systemInstruction": {"parts": [{"text": system}]},
                    "contents": [{"role": "user", "parts": [{"text": user}]}],
                    "generationConfig": config}
            started = time.time()
            try:
                out = gemini_request("POST", f"models/{urllib.parse.quote(model)}:generateContent", body, timeout=300)
                parts = out["candidates"][0]["content"]["parts"]
                result = json.loads("".join(p.get("text", "") for p in parts if not p.get("thought")))
                print(f"{model} 응답 {time.time() - started:.0f}초")
                return result, model
            except urllib.error.HTTPError as e:
                msg = http_message(e)
                last = f"{model}: HTTP {e.code} {msg}".strip()
                if e.code == 400 and "thinking" in msg.lower() and "thinkingConfig" in config:
                    print(f"{model}은 thinkingLevel 설정을 받지 않아 빼고 다시 보냅니다.")
                    config = {k: v for k, v in config.items() if k != "thinkingConfig"}
                    continue
                if e.code in (401, 403):
                    sys.exit(f"Gemini 키가 거부됐습니다: {last}")
                if e.code not in BUSY:
                    print(f"  {last} → 다른 모델로")
                    break
            except (urllib.error.URLError, TimeoutError, OSError, KeyError, IndexError, ValueError) as e:
                last = f"{model}: {type(e).__name__} ({time.time() - started:.0f}초)"
            attempt += 1
            print(f"  {last} ({attempt}/2)")
            if attempt < 2:
                time.sleep(30)
    raise GeminiBusy(f"모든 모델이 실패했습니다. 마지막 오류: {last}")


# ---------- AI 결과 검사 ----------
def text(v, limit):
    s = re.sub(r"\s+", " ", str(v or "")).strip()
    return s if len(s) <= limit else s[: limit - 1].rstrip() + "…"


def star(v):
    r = round(num(v) * 2) / 2
    return min(5.0, max(0.5, r))


def valid_predictions(raw, wish_ids):
    predictions = {}
    for p in raw.get("predictions") or []:
        if isinstance(p, dict) and p.get("id") in wish_ids and p["id"] not in predictions:
            predictions[p["id"]] = {"rating": star(p.get("rating")), "reason": text(p.get("reason"), 160)}
    return predictions


def validate(raw, data, known_tmdb):
    predictions = valid_predictions(raw, {m["id"] for m in data["watchlist"]})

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
                     "title": text(korean_title(hit, r["media_type"], r.get("title")), 80),
                     "year": year_of(hit), "poster_path": hit.get("poster_path"),
                     "rating": star(r.get("rating")), "reason": text(r.get("reason"), 160)})
    return predictions, recs


def item_for_ai(m, public):
    return {**{k: m[k] for k in ("id", "title", "year", "director", "genre", "region", "media_type")},
            "public_rating": public.get(m["id"])}


def carry_predictions(old, data):
    """지난 예상 별점 중 아직 보고 싶은 영화에 있는 것만 남기고, 추천에서 담은 작품은 추천 별점을 그대로 쓴다."""
    wish = {m["id"]: m for m in data["watchlist"]}
    preds = {k: v for k, v in (old.get("predictions") or {}).items() if k in wish}
    recs = {(r.get("media_type") or "movie", int(r["tmdb_id"])): r for r in (old.get("recommendations") or []) if r.get("tmdb_id")}
    for mid, m in wish.items():
        r = recs.get(tmdb_key(m))
        if mid not in preds and r and num(r.get("rating")) > 0:
            preds[mid] = {"rating": star(r["rating"]), "reason": text(r.get("reason"), 160)}
    return preds


def save(path, out):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2, sort_keys=True)
        f.write("\n")


def busy(e):
    # Gemini가 잠깐 몰린 것뿐이라 실패로 끝내지 않는다 (3시간마다 다시 돌므로 실패 메일만 쌓인다)
    print(f"::warning::{e} 3시간 뒤 다음 실행에서 다시 시도합니다.")


def main(path):
    docs = fetch_all()
    if not docs:
        sys.exit("기록을 하나도 받지 못해 멈춥니다.")
    data = build_input(docs)
    digest, w_digest = source_hash(data), watched_hash(data)

    try:
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
    except (OSError, ValueError):
        old = {}
    if old.get("source_hash") == digest and not FORCE:
        if old.get("model") == MODEL or old.get("generated_at", "")[:10] == datetime.now(KST).date().isoformat():
            print("기록이 지난번과 같아서 새로 만들지 않습니다.")
            return
        # 지난번엔 정한 모델이 막혀서 다른 모델로 만들었다면, 하루에 한 번은 정한 모델로 다시 시도한다
        print(f"지난 결과는 {old.get('model')}로 만든 것이라 {MODEL}로 다시 만들어 봅니다.")
        old = {**old, "watched_hash": None}
    if not GEMINI_KEY:
        sys.exit("GEMINI_API_KEY 시크릿이 없습니다. 저장소 Settings > Secrets and variables > Actions에 등록해 주세요.")

    now = datetime.now(KST).isoformat(timespec="minutes")
    carried = carry_predictions(old, data)
    light = not FORCE and old.get("watched_hash") == w_digest and old.get("recommendations")

    if light:
        # 본 영화는 그대로이고 보고 싶은 영화만 바뀜: 추천은 두고 빠진 예상 별점만 채운다
        missing = [m for m in data["watchlist"] if m["id"] not in carried]
        print(f"본 영화 기록은 그대로입니다. 예상 별점이 없는 영화 {len(missing)}편만 채웁니다.")
        out = {**old, "generated_at": now, "source_hash": digest, "predictions": carried}
        if missing:
            public = {m["id"]: public_rating(m) for m in data["watched"] + missing}
            payload = {"watched": [{**item_for_ai(m, public), "viewings": m["viewings"]} for m in data["watched"]],
                       "targets": [item_for_ai(m, public) for m in missing]}
            try:
                raw, _ = ask_gemini(payload, PREDICT_SYSTEM, PREDICT_SCHEMA)
                carried.update(valid_predictions(raw, {m["id"] for m in missing}))
            except GeminiBusy as e:
                # 담아 둔 추천 별점은 먼저 저장하고, 나머지는 다음 실행(3시간 뒤)에 다시 시도한다
                save(path, {**out, "source_hash": None})
                return busy(e)
        save(path, out)
        print(f"예상 별점 {len(carried)}개 저장 (추천 {len(out.get('recommendations') or [])}개는 그대로)")
        return

    print(f"본 영화 {len(data['watched'])}편, 보고 싶은 영화 {len(data['watchlist'])}편으로 분석합니다. 모델: {MODEL}")
    public = {m["id"]: public_rating(m) for m in data["watched"] + data["watchlist"]}
    facts = year_facts(data, public)
    payload = {
        "years": sorted(facts),
        "facts": facts,
        "watched": [{**item_for_ai(m, public), "viewings": m["viewings"]} for m in data["watched"]],
        "watchlist": [item_for_ai(m, public) for m in data["watchlist"]],
    }
    try:
        raw, used_model = ask_gemini(payload)
    except GeminiBusy as e:
        if carried != (old.get("predictions") or {}):
            save(path, {**old, "predictions": carried, "source_hash": None})
        return busy(e)
    known = {k for k in map(tmdb_key, data["watched"] + data["watchlist"]) if k}
    predictions, recs = validate(raw, data, known)
    if not predictions and not recs:
        sys.exit("AI 결과에서 쓸 수 있는 내용이 없어 저장하지 않습니다.")

    save(path, {"generated_at": now, "model": used_model, "source_hash": digest, "watched_hash": w_digest,
                "predictions": {**carried, **predictions}, "recommendations": recs})
    print(f"예상 별점 {len(predictions)}개, 추천 {len(recs)}개 저장")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "ai.json")
