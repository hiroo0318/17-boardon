/* 팀·본부 위클리, 전사 정리 — 데모 동작 */
/* DEMO: 확정·수정·요약은 화면 안에서만 바뀐다 | 교체: 위클리 API(조회·수정 저장·확정·확정 취소·요약 요청) */
(function () {
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var wk, snapshot = null, backState = 'default';

  function show(sel, on) { $$(sel).forEach(function (el) { el.hidden = !on; }); }

  /* 같은 항목(data-key)의 펼침 상태를 보기 ↔ 수정 목록 사이에 옮긴다 */
  function copyExpand(fromSel, toSel) {
    $$(fromSel + ' [data-key]').forEach(function (li) {
      var src = $('.expander__toggle', li), dst = $(toSel + ' [data-key="' + li.getAttribute('data-key') + '"] .expander__toggle');
      if (src && dst) UI.setExpanded(dst, src.getAttribute('aria-expanded') === 'true');
    });
  }

  function weeklyState(name) {
    if (!wk) return;
    var prev = wk.getAttribute('data-wk');
    if (name === 'editing') {
      backState = prev === 'editing' ? backState : (prev || 'default');
      snapshot = { list: $('#editList') && $('#editList').innerHTML, removed: $('#removedList') && $('#removedList').innerHTML,
        sums: $$('#sumEdit textarea').map(function (t) { return t.value; }) };
      /* 요약이 없을 때는 요약 칸을 비워 직접 쓰게 한다 */
      if (backState === 'no-summary') $$('#sumEdit textarea').forEach(function (t) { t.value = ''; });
      wk.setAttribute('data-wk', 'editing');
      show('.view-only', false); show('.edit-only', true);
      copyExpand('#viewArea, #basisList, #byTask', '#editList');
      return;
    }
    if (prev === 'editing') copyExpand('#editList', '#viewArea, #basisList, #byTask');
    wk.setAttribute('data-wk', name);
    show('.view-only', true); show('.edit-only', false);
    var confirmed = name === 'confirmed', notReady = name === 'not-ready', noSum = name === 'no-summary';
    if ($('#confirmBtn')) $('#confirmBtn').hidden = confirmed || notReady;
    if ($('#confirmInfo')) $('#confirmInfo').hidden = !confirmed;
    show('.before-confirm', !confirmed);
    if ($('#sumMeta')) $('#sumMeta').innerHTML = confirmed ? '확정 11/27 17:20 고정' : '정리 11/27 17:00 · <span class="chip chip--warn">정리 후 변경 1건</span>';
    if ($('#notReady')) $('#notReady').hidden = !notReady;
    if ($('#devTeamStat')) $('#devTeamStat').innerHTML = notReady ? '<b>개발팀</b><span class="chip chip--warn">미확정</span>' : '<b>개발팀</b><span class="chip chip--ok">확정</span><span class="muted">11/27 16:45</span>';
    show('.dev-part', !notReady);
    if ($('#noSummary')) $('#noSummary').hidden = !noSum;
    if ($('#aiSummary') && $('#noSummary')) $('#aiSummary').hidden = noSum;
    if ($('#byTask')) $('#byTask').hidden = !noSum;
    show('.sum-only', !noSum);
    /* 건수 — 팀 미확정이면 확정된 팀 항목만 센다 */
    $$('[data-n-default]').forEach(function (el) { el.textContent = notReady ? el.getAttribute('data-n-notready') : el.getAttribute('data-n-default'); });
  }
  window.weeklyState = weeklyState;

  function countRemoved() {
    var n = $$('#removedList > li').length;
    if ($('#removedN')) $('#removedN').textContent = n + '건';
  }

  document.addEventListener('DOMContentLoaded', function () {
    wk = $('#wk');
    if (!wk) return;

    /* 팀원 필터 — 드롭다운에서 전체 또는 여러 명을 고른다. 고른 사람의 항목만, 빈 묶음은 숨김 */
    var mf = $('#memberFilter');
    if (mf) {
      var pop = $('#mfPop'), btn = $('#mfBtn');
      var setOpen = function (on) { pop.hidden = !on; btn.setAttribute('aria-expanded', String(on)); if (on) $('#mfSearch').focus(); };
      var apply = function () {
        var picked = $$('#mfList input:checked').map(function (c) { return c.value; });
        $('#mfAll').checked = picked.length === 0;
        $('#mfVal').textContent = picked.length === 0 ? '전체' : picked.length === 1 ? picked[0] : picked[0] + ' 외 ' + (picked.length - 1) + '명';
        mf.classList.toggle('is-on', picked.length > 0);
        $$('#viewArea .xi').forEach(function (li) { li.hidden = picked.length > 0 && picked.indexOf(li.getAttribute('data-who')) < 0; });
        $$('#viewArea .grp').forEach(function (g) { g.hidden = !$$('.xi', g).some(function (li) { return !li.hidden; }); });
      };
      btn.addEventListener('click', function () { setOpen(pop.hidden); });
      $('#mfDone').addEventListener('click', function () { setOpen(false); btn.focus(); });
      $('#mfClear').addEventListener('click', function () { $$('#mfList input').forEach(function (c) { c.checked = false; }); apply(); });
      $('#mfAll').addEventListener('change', function () { if (this.checked) { $$('#mfList input').forEach(function (c) { c.checked = false; }); } apply(); });
      $('#mfList').addEventListener('change', apply);
      $('#mfSearch').addEventListener('input', function () {
        var q = this.value.trim();
        $$('#mfList .mf__opt').forEach(function (o) { o.hidden = !!q && o.textContent.indexOf(q) < 0; });
      });
      document.addEventListener('click', function (e) { if (!pop.hidden && !mf.contains(e.target)) setOpen(false); });
      mf.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !pop.hidden) { e.stopPropagation(); setOpen(false); btn.focus(); } });
    }

    /* 팀 위클리 보기 — 고른 팀으로 간다 */
    if ($('#teamGoSel')) $('#teamGoSel').addEventListener('change', function () { $('#teamGoBtn').href = this.value; });

    /* 원래 내용 보기 */
    document.addEventListener('click', function (e) {
      var o = e.target.closest('.orig-btn'); if (!o) return;
      var t = o.parentNode.querySelector('.orig'); t.hidden = !t.hidden; o.setAttribute('aria-expanded', String(!t.hidden));
    });

    /* 요약 근거 목록 */
    if ($('#basisToggle')) $('#basisToggle').addEventListener('click', function () {
      var l = $('#basisList'); l.hidden = !l.hidden; this.setAttribute('aria-expanded', String(!l.hidden));
    });

    if ($('#editBtn')) $('#editBtn').addEventListener('click', function () { weeklyState('editing'); });
    if ($('#confirmBtn')) $('#confirmBtn').addEventListener('click', function () { weeklyState('confirmed'); UI.toast('확정했어요 — 위 단계로 올라갔어요'); });
    /* CHG v1.1.0: 확정 취소 — 본부장은 본부 확정을 취소할 수 있고, 팀장은 본부 확정 동안만 취소가 막힘 */
    if ($('#unconfirmBtn')) $('#unconfirmBtn').addEventListener('click', function () { weeklyState('default'); UI.toast(this.getAttribute('data-toast') || '확정을 취소했어요'); }); // DEMO: 본부가 미확정인 것으로 보고 늘 취소된다 | 교체: 팀 위클리는 본부 위클리가 확정돼 있으면 버튼을 막고 사유 표시(본부장이 본부 확정을 취소하면 다시 가능), 본부 위클리 취소 시 전사 정리에서 바로 빠짐
    /* CHG v1.1.0: 다시 만들기는 팀장이 고친 요약을 덮어쓴다고 안내 */
    if ($('#regenBtn')) $('#regenBtn').addEventListener('click', function () {
      var b = this; b.disabled = true; b.textContent = '만드는 중…';
      setTimeout(function () { b.disabled = false; b.textContent = '다시 만들기'; if ($('#sumMeta')) $('#sumMeta').textContent = '다시 만듦 · 지금'; UI.toast('요약을 다시 만들었어요 — 고친 요약은 새 요약으로 바뀌어요'); }, 1200); // DEMO: 1.2초 뒤 같은 문장 | 교체: 요약 요청 API(팀장이 고친 요약은 새 요약으로 덮어씀)
    });
    /* CHG v1.4.0: 요약은 요청한 사람의 연결 프로그램이 본인 Claude Code로 만든다 — 요청 전에는 '요약 만들기', 실패 뒤에는 '요약 다시 시도' */
    if ($('#retrySum')) $('#retrySum').addEventListener('click', function () { weeklyState('default'); UI.toast('요약을 만들었어요'); }); // DEMO: 누르면 바로 만들어진 것으로 보고, 버튼 이름은 늘 '요약 만들기' | 교체: 요청자의 연결 프로그램으로 요약 요청, 실패하면 버튼을 '요약 다시 시도'로

    /* 수정 중 — 빼기·되돌리기·저장·취소 */
    if ($('#editList')) {
      wk.addEventListener('click', function (e) {
        var rm = e.target.closest('.er__rm'), back = e.target.closest('.er__back');
        if (!rm && !back) return;
        var li = (rm || back).closest('.er');
        var tg = $('.expander__toggle', li); if (tg) UI.setExpanded(tg, false);
        $('.er__rm', li).hidden = !!rm; $('.er__back', li).hidden = !rm;
        (rm ? $('#removedList') : $('#editList')).appendChild(li);
        countRemoved();
      });
      $('#editCancel').addEventListener('click', function () {
        if (snapshot) {
          $('#editList').innerHTML = snapshot.list; $('#removedList').innerHTML = snapshot.removed; countRemoved();
          $$('#sumEdit textarea').forEach(function (t, i) { t.value = snapshot.sums[i]; });
        }
        weeklyState(backState);
      });
      /* 저장 — 고친 문장·뺀 항목·요약을 보기 화면에 옮긴다. DEMO: 화면 안에서만 바뀐다 | 교체: 위클리 수정 저장 API */
      $('#editSave').addEventListener('click', function () {
        $$('#editList > .er').forEach(function (li) {
          var k = li.getAttribute('data-key'), v = $('.er__in', li).value;
          $$('#viewArea [data-key="' + k + '"], #basisList [data-key="' + k + '"], #byTask [data-key="' + k + '"]').forEach(function (x) {
            x.classList.toggle('is-cut', false);
            var t = $('.xi__t', x); if (t && t.textContent !== v) t.textContent = v;
          });
        });
        $$('#removedList > .er').forEach(function (li) {
          $$('.xi[data-key="' + li.getAttribute('data-key') + '"]').forEach(function (x) { x.classList.toggle('is-cut', true); });
        });
        $$('#sumEdit textarea').forEach(function (t) {
          var p = $('[data-sum="' + t.id + '"] .sum__txt'); if (p && t.value.trim()) p.textContent = t.value.trim();
        });
        weeklyState(backState); UI.toast('수정한 내용을 저장했어요 — 확정은 따로 해요');
      });
    }
  });
})();
