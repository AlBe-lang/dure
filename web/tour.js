// 처음 켰을 때 사용 안내. 화면 위 말풍선이 하나씩 짚어 준다.
// app.js가 window.DureTour.start({ agents, onEnd })로 부른다. 처음 한 번은 자동, 그다음은 설정 → 화면 → "사용 안내 다시 보기".
// 메신저 연결 가이드도 같은 카드로: start({ steps, alive, onEnd }). 단계마다 target(선택자 · 함수) · until · wait · go · onGo · onEnter · optional
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const visible = (el) => !!el && !el.hidden && el.getClientRects().length > 0;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function steps(agents) {
    const list = agents.length
      ? `<ul class="tour__agents">${agents.map((a) => `<li><b>${esc(a.name)}</b>${a.ready ? `<span class="ok">${t("✓ 준비됐어요")}</span>` : `<span class="no">${t("설치나 로그인이 필요해요")}</span>`}</li>`).join("")}</ul>`
      : `<p class="tour__warn">${t("아직 찾은 에이전트가 없어요. Claude Code · Codex · Gemini 중 하나를 설치하고 로그인한 뒤 설정 → 에이전트에서 \"다시 찾기\"를 눌러 주세요.")}</p>`;
    return [
      { title: t("두레에 오신 걸 환영해요 👋"),
        body: `<p>${t("몇 번만 눌러 보면 첫 결과물까지 만들 수 있어요. 2분이면 돼요.")}</p><p><b>${t("이 컴퓨터에서 찾은 에이전트")}</b></p>${list}`, go: t("시작하기") },
      { target: "#open-new", until: () => $("#dlg-new")?.open,
        title: t("첫 대화를 시작해요"), body: `<p>${t("오른쪽 위 <b>새 대화</b>를 눌러 보세요.")}</p>` },
      { target: "#pick-agent",
        title: t("일을 맡길 에이전트를 골라요"), body: `<p>${t("처음이라면 <b>Claude Code</b>를 추천해요. 대화마다 에이전트 하나가 일해요.")}</p>` },
      { target: "#dlg-new .folder-pick", until: () => !!$("#picked-folder")?.textContent.trim(),
        title: t("결과물이 저장될 폴더예요"), body: `<p>${t("<b>내 컴퓨터</b>를 누르면 폴더 창이 <b>에이전트작업</b> 폴더에서 열려요. 그 안에서 <b>새 폴더</b>를 만들어 고르면 돼요.")}</p><p>${t("에이전트는 <b>고른 폴더 안에서만</b> 일해요.")}</p>` },
      { target: "#new-ok", until: () => !$("#dlg-new")?.open && !!$("#panes .composer textarea"),
        title: t("대화를 열어요"), body: `<p>${t("<b>대화 시작</b>을 눌러 보세요.")}</p>` },
      { target: "#panes .composer textarea",
        title: t("하고 싶은 일을 적어요"), body: `<p>${t("말하듯 쓰면 돼요. 이런 걸 맡겨 보세요.")}</p><div class="tour__chips">${[t("간단한 자기소개 웹페이지 만들어 줘"), t("이 폴더에 있는 파일들 정리해 줘"), t("가계부 엑셀 월별 합계 내 줘")].map((x) => `<button type="button" data-fill="${esc(x)}">${esc(x)}</button>`).join("")}</div>` },
      { target: "#panes .b-perm",
        title: t("해도 될까요? 카드"), body: `<p>${t("에이전트가 파일을 고치거나 무언가를 설치하기 전에 카드로 물어요.")}</p><p>${t("<b>허용</b> 한 번만 · <b>거부</b> 하지 않기 · <b>항상 허용</b> 이 폴더에서는 다시 묻지 않기. 빨간 카드는 되돌리기 어려운 일이라 \"항상 허용\"이 없어요.")}</p>` },
      { target: "#toggle-preview", skipIfMissing: true,
        title: t("결과를 바로 열어 봐요"), body: `<p>${t("에이전트가 만든 화면은 <b>미리보기</b>로 바로 볼 수 있어요.")}</p>` },
      { target: "#bell",
        title: t("확인을 기다리는 일은 여기에"), body: `<p>${t("내 확인이 필요한 일이 종 모양에 모여요. 설정 → 알림에서 <b>Slack · Discord · Telegram · 카카오톡</b>으로도 받을 수 있어요.")}</p>` },
      { title: t("준비 끝! 🎉"),
        body: `<p>${t("이제 혼자서도 쓸 수 있어요. 다음에 해 볼 만한 것:")}</p><ul class="tour__next-list"><li>${t("<b>새 프로젝트</b>로 여러 에이전트가 같이 일하게 하기")}</li><li>${t("설정 → 알림에서 <b>메신저 연결</b>")}</li></ul><p class="tour__muted">${t("이 안내는 설정 → 화면 → \"사용 안내 다시 보기\"로 언제든 다시 볼 수 있어요.")}</p>`,
        go: t("끝내기") },
    ];
  }

  let root, spot, card, STEPS = [], i = -1, raf = 0, opts = {};
  function build() {
    root = document.createElement("div");
    root.className = "tour"; root.setAttribute("popover", "manual");
    root.innerHTML = '<div class="tour__spot"></div><div class="tour__card" role="dialog" aria-live="polite" aria-label="' + t("사용 안내") + '"></div>';
    document.body.appendChild(root);
    spot = $(".tour__spot", root); card = $(".tour__card", root);
    // 짚은 곳을 직접 누르는 단계: 조건(until)이 맞으면 다음으로
    addEventListener("keydown", (e) => { if (e.key === "Escape" && i >= 0 && !document.querySelector("dialog[open]")) end(); });
  }
  const raise = () => { try { root.hidePopover(); } catch (_) {} try { root.showPopover(); } catch (_) {} };   // 열린 대화상자보다 위로
  const target = () => { const s = STEPS[i]; const t = typeof s?.target === "function" ? s.target() : s?.target ? $(s.target) : null; return visible(t) ? t : null; };

  function place() {
    if (i < 0) return;
    if (opts.alive && !opts.alive()) return end();   // 가이드가 열린 설정 창을 닫으면 같이 끝낸다
    const s = STEPS[i];
    if (s.until && s.until()) { show(i + 1); }
    const t = target(), pad = 6;
    if (!t) {
      spot.classList.add("is-none"); card.classList.add("is-center");
      card.style.left = `${(innerWidth - card.offsetWidth) / 2}px`; card.style.top = `${Math.max(16, (innerHeight - card.offsetHeight) / 2)}px`;
    } else {
      const r = t.getBoundingClientRect();
      spot.classList.remove("is-none"); card.classList.remove("is-center");
      Object.assign(spot.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
      const cw = card.offsetWidth, ch = card.offsetHeight, gap = 16;
      let top = r.bottom + gap;
      if (top + ch > innerHeight - 12) top = r.top - ch - gap;
      let left = Math.min(Math.max(12, r.left + r.width / 2 - cw / 2), innerWidth - cw - 12);
      if (top < 12) { top = Math.min(innerHeight - ch - 12, Math.max(12, r.top)); if (r.right + gap + cw < innerWidth) left = r.right + gap; }
      card.style.left = `${left}px`; card.style.top = `${top}px`;
    }
    raf = requestAnimationFrame(place);
  }

  function show(n) {
    i = n;
    while (i < STEPS.length && STEPS[i].skipIfMissing && !target()) i++;
    if (i >= STEPS.length) return end();
    const s = STEPS[i];
    try { s.onEnter?.(); } catch (_) {}
    const tg = target();
    if (tg) setTimeout(() => tg.scrollIntoView?.({ block: opts.steps ? "center" : "nearest" }), 0);   // 가이드는 가운데로 (설정 창 아래 끝에 걸리지 않게)   // 위치는 매 프레임 다시 잡는다
    const dots = STEPS.map((_, k) => `<i class="${k === i ? "on" : ""}"></i>`).join("");
    card.innerHTML = `<p class="tour__step">${i + 1} / ${STEPS.length}</p><h3 class="tour__title">${s.title}</h3><div class="tour__body">${typeof s.body === "function" ? s.body() : s.body}</div>
      <div class="tour__foot"><div class="tour__dots" aria-hidden="true">${dots}</div><div class="tour__btns">
      ${i < STEPS.length - 1 ? `<button type="button" class="tour__skip">${s.optional ? t("건너뛰기") : opts.stop || t("건너뛰기")}</button>` : ""}
      ${s.until ? `<span class="tour__wait">${s.wait || t("눌러 보세요")}</span>` : `<button type="button" class="tour__go">${s.go || t("다음")}</button>`}</div></div>`;
    $(".tour__skip", card)?.addEventListener("click", () => (s.optional ? show(i + 1) : end()));
    $(".tour__go", card)?.addEventListener("click", () => { try { s.onGo?.(); } catch (_) {} raise(); show(i + 1); });
    card.querySelectorAll("[data-fill]").forEach((b) => b.addEventListener("click", () => {
      const ta = $("#panes .composer textarea"); if (ta) { ta.value = b.dataset.fill; ta.dispatchEvent(new Event("input", { bubbles: true })); ta.focus(); }
    }));
    raise();
    $(".tour__go", card)?.focus({ preventScroll: true });
  }

  function start(o = {}) {
    opts = o; if (!root) build();
    STEPS = o.steps || steps(o.agents || []);
    cancelAnimationFrame(raf); raise(); show(0); place();
  }
  function end() {
    cancelAnimationFrame(raf); i = -1;
    try { root.hidePopover(); } catch (_) {}
    opts.onEnd?.();
  }
  window.DureTour = { start };
})();
