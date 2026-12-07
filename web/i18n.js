// 앱 4개 언어: 한국어 · English · 日本語 · 简体中文
// 열쇠는 한국어 원문 그대로다. 사전에 없으면 한국어가 그대로 보인다(빠진 번역은 검사 스크립트로 찾는다).
//   t("대화 {n}개", { n: 3 })   → 사전의 번역에 {n}을 채운다
//   고정 글(index.html): 화면에 그려진 글자와 placeholder · aria-label · title을 자동으로 바꾼다
window.DureI18n = (() => {
  const LANGS = [
    { id: "ko", name: "한국어" }, { id: "en", name: "English" }, { id: "ja", name: "日本語" }, { id: "zh", name: "简体中文" },
  ];
  const DICT = { en: {}, ja: {}, zh: {} };
  const LOCALE = { ko: "ko-KR", en: "en-US", ja: "ja-JP", zh: "zh-CN" };
  let lang = "ko";

  const fill = (s, p) => (p ? s.replace(/\{(\w+)\}/g, (m, k) => (p[k] ?? m)) : s);
  function t(ko, params) { return fill((lang !== "ko" && DICT[lang]?.[ko]) || ko, params); }
  function add(l, obj) { Object.assign(DICT[l], obj); }
  const has = (s) => /[가-힣]/.test(s);

  // 고정 글 바꾸기: 처음 본 한국어를 기억해 두고 언어가 바뀔 때마다 그 원문으로 다시 찾는다
  const origText = new WeakMap(), origAttr = new WeakMap();
  const ATTRS = ["placeholder", "aria-label", "title", "alt"];
  function translateDom(root = document.body) {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (n.parentElement?.closest("script, style, [data-no-i18n], .msgs, textarea")) continue;   // 대화 내용은 번역하지 않는다
      let o = origText.get(n);
      // 앱이 나중에 글을 바꿨으면(기억한 원문도, 그 번역도 아니면) 지금 글을 새 원문으로 삼는다
      if (o !== undefined && n.nodeValue !== o && n.nodeValue !== o.replace(o.trim(), t(o.trim()))) o = undefined;
      if (o === undefined) { if (!has(n.nodeValue)) { origText.delete(n); continue; } o = n.nodeValue; origText.set(n, o); }
      const key = o.trim(), out = t(key);
      n.nodeValue = out === key ? o : o.replace(key, out);
    }
    root.querySelectorAll?.("*").forEach((el) => {
      if (el.closest("[data-no-i18n], .msgs")) return;
      let m = origAttr.get(el);
      for (const a of ATTRS) {
        const v = el.getAttribute(a);
        if (v == null) continue;
        if (!m) { m = {}; origAttr.set(el, m); }
        if (a in m && v !== m[a] && v !== t(m[a])) delete m[a];   // 앱이 나중에 바꾼 값이면 새 원문으로
        if (!(a in m)) { if (!has(v)) continue; m[a] = v; }
        el.setAttribute(a, t(m[a]));
      }
    });
  }

  function setLang(l) {
    lang = LANGS.some((x) => x.id === l) ? l : "ko";
    document.documentElement.lang = lang;
    translateDom(document.body);
    document.title = t("두레");
  }
  // 처음엔 컴퓨터(브라우저) 언어
  const guess = () => { const n = (navigator.language || "ko").slice(0, 2); return LANGS.some((x) => x.id === n) ? n : "en"; };

  return { t, add, setLang, translateDom, guess, LANGS, get lang() { return lang; }, get locale() { return LOCALE[lang]; } };
})();
window.t = window.DureI18n.t;
