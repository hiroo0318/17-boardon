# 컴포넌트 블록 — {채널}

반복 인터랙션 UI만 등록한다(버튼·입력·모달·탭 등). 페이지 고유 표현 영역은 등록하지 않는다.
블록 CSS는 토큰(`var(--…)`)만 참조한다 — 색·간격·타이포 값을 직접 쓰지 않는다.

## 토큰

| 토큰 | 용도 |
|---|---|
| `--color-primary` | 주 버튼·링크 |
| `--color-danger` | 오류 문구·삭제 |
| `--space-2` / `--space-4` | 요소 간격 |
| `--font-body` | 본문 타이포 |

## 블록

### 버튼 `.btn`

- 마크업: `<button type="button" class="btn btn--primary">라벨</button>`
- 변형: `.btn--primary`, `.btn--danger`, `.btn--ghost`
- 상태: `:disabled` 비활성, `:focus-visible` 포커스 링

### 입력 필드 `.field`

- 마크업: `<div class="field"><label for="x">라벨</label><input id="x"></div>` — `data-m`은 `.field`에 붙인다(void 요소 금지)
- 상태: `.field.is-error` 오류 테두리

### 모달 `.modal`

- 마크업: `<div id="{기능}Modal" class="modal" role="dialog" aria-modal="true" hidden>…</div>`
- 동작: 여는 버튼이 `hidden` 제거, 닫기 버튼이 `hidden` 추가(페이지 JS)
