# 컴포넌트 블록 — front

반복 인터랙션 UI만 등록한다. 페이지 고유 표현 영역(보드 열·카드 배치, 위클리 묶음, KPI 과제 줄 등)은 등록하지 않는다.
블록 CSS는 토큰(`var(--…)`)만 참조한다. 토큰·블록 정의는 `resources/css/base.css`, 앱 셸(왼쪽 메뉴·페이지 머리)은 `resources/css/app.css`.
디자인 기준: 시안 B(카드형) — 삼구 CI 녹색, 둥근 카드(14~20px), 알약형 버튼.

## 토큰

| 토큰 | 값 · 용도 |
|---|---|
| `--c-bg` / `--c-surface` / `--c-surface-2` / `--c-surface-3` | #f4f5f2 화면 바탕 · #fff 카드·구역 · #eceee9 열 바탕 · #eef0eb 세그먼트 바탕 |
| `--c-border` / `--c-border-strong` / `--c-border-dash` | 구분선 · 입력 테두리 · 점선 상자 |
| `--c-text` / `--c-text-2` / `--c-muted` / `--c-faint` | #2b2e30 본문 · 보조 · #54585a 흐린 글자 · 더 흐린 글자 |
| `--c-primary` (`-hover`, `-soft`, `-tint`, `-text`) | #3f7a1a 주 버튼·선택 · 옅은 채움 · 아주 옅은 바탕 · 녹색 글자 |
| `--c-accent` | #78be20 포커스·끌어 놓기 강조 |
| `--c-warm` (`-soft`, `-line`) | #7a6340 이월·주의 · #f7f2e6 바탕 |
| `--c-danger` (`-soft`) / `--c-info` (`-soft`) | 오류·중단 · 안내 |
| `--fs-xs` ~ `--fs-2xl` | 11 · 12 · 13 · 14 · 15 · 17 · 28px |
| `--sp-1` ~ `--sp-8` | 4 · 8 · 12 · 16 · 20 · 24 · 32px |
| `--radius-sm` ~ `--radius-2xl`, `--radius-pill` | 6 · 10 · 14 · 18 · 20px · 알약 |
| `--shadow-card` / `--shadow-raise` / `--shadow-panel` | 카드 · 떠오름(호버) · 패널·모달 |
| `--h-control` / `--h-control-sm` | 36 · 30px 컨트롤 높이 |

## 앱 셸 (`app.css`)

- 왼쪽 메뉴 `nav.gnb` — `data-area`(지금 화면의 영역: `work`·`struct`·`admin`), 영역 탭 `.gnb__area[aria-selected]`, 영역별 메뉴 `.gnb__menu[data-area]`, 현재 메뉴 `.gnb__link[aria-current="page"]`, 다른 영역을 볼 때 `.gnb__back`. 동작은 `common.js`(`initGnb`).
- 페이지 머리 `.page-head` > `.page-title` · `.page-head__end`, 주 이동 `.week`, 숫자 줄 `.stats`, 도구 줄 `.toolbar`.

## 블록 (`base.css`)

### 버튼 `.btn`

- 마크업: `<button type="button" class="btn btn--primary">라벨</button>`
- 변형: `.btn--primary`, `.btn--soft`, `.btn--ghost`, `.btn--danger`, `.btn--sm`, `.btn--icon`
- 상태: `:disabled`, `:focus-visible`

### 칩 `.chip`

- 마크업: `<span class="chip chip--kpi">과제 2</span>` (누르는 칩은 `<button class="chip …">`, 링크는 `<a class="chip chip--link">`)
- 변형: `.chip--kpi`(과제), `.chip--empty`(미연결·기타), `.chip--link`(관련 링크), `.chip--warn`(이월·주의·미확정), `.chip--source`(출처·직책자 수정), `.chip--ok`(정상·확정), `.chip--danger`(중단)

### 상태 배지 `.status`

- 마크업: `<span class="status status--doing">진행 중</span>` (앞에 점)
- 변형: `.status--doing`, `.status--wait`, `.status--issue`, `.status--hold`

### 입력 필드 `.field`

- 마크업: `<div class="field"><label class="field__label" for="x">라벨</label><input class="input" id="x"><span class="field__error" hidden>…</span></div>` — `data-m`은 `.field`에 붙인다
- 입력 요소: `.input`, `.select`, `.textarea` · 보조: `.field__hint`, `.field__error`

### 세그먼트 `.seg`

- 마크업: `<div class="seg" role="group"><button type="button" aria-pressed="true">계획</button>…</div>` 또는 `<label><input type="radio"><span>…</span></label>`
- 변형: `.seg--white`(흰 바탕), `.seg--solid`(선택이 녹색)

### 체크 `.check`

- 마크업: `<label class="check"><input type="checkbox"> 라벨</label>`

### 알림 줄 `.notice`

- 마크업: `<div class="notice notice--info"><span>문구</span><span class="notice__actions">버튼…</span></div>`
- 변형: `.notice--info`, `.notice--ok`, `.notice--danger`

### 흰 구역 `.box`

- 마크업: `<section class="box"><div class="box__head"><h2 class="box__title">제목</h2><span class="box__sub">보조</span><span class="box__actions">버튼…</span></div>…</section>`
- 변형: `.box--dashed`

### 표 `.tbl`

- 마크업: `<div class="tbl-wrap"><table class="tbl">…</table></div>`

### 탭 `.tabs`

- 마크업: `<nav class="tabs"><a href="…" aria-current="page">…</a>…</nav>` (화면 이동) 또는 `button[aria-selected]`

### 펼치기 `.expander`

- 마크업: `<button type="button" class="expander__toggle" data-expand="{대상 id}" aria-expanded="false">▸</button>` + `<div class="expander__body" id="{대상 id}" hidden>` 안에 `.expander__row` > `.expander__key` · `.expander__val`
- 동작: `[data-expand]`를 누르면 대상 `hidden`을 바꾼다. 전체 펼치기·닫기는 `[data-expand-all="open|close"][data-expand-scope="#범위"]`(숨긴 항목은 건드리지 않음). `UI.setExpanded(btn, on)`, `UI.expandAll(scope, on)` (`common.js`)

### 오른쪽 패널 `.panel`

- 마크업: `<div id="{기능}Panel" class="panel" role="dialog" aria-modal="true" hidden>` + `__head`(`__title`)·`__body`·`__foot` — 떠 있는 둥근 패널
- 동작: `data-ui-open="{id}"` / `data-ui-close="{id}"` 또는 `UI.open(id)` / `UI.close(id)` (`common.js`) — 바깥 누름·Esc로 닫힘

### 가운데 모달 `.modal`

- 마크업: `<div id="{기능}Modal" class="modal" role="dialog" aria-modal="true" hidden>` + `__head`·`__body`·`__foot`
- 변형: `.modal--wide`
- 동작: 패널과 같다

### 알림 토스트

- 동작: `UI.toast("문구")` — 화면 아래에 잠깐 보인다 (`common.js`)
