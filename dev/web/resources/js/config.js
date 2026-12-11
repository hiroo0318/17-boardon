/* 보드온 연결 설정 — 공개 키만 둔다(secret key 금지) */
window.BOARDON_CONFIG = {
  supabaseUrl: 'https://ultrjuxpudxlfllovcqq.supabase.co',
  publishableKey: 'sb_publishable_972WNRyatAa2xYoRhKlc_A_uKxewYnB',
  schema: 'boardon',
  /* 연결 프로그램 버전 — latest보다 낮으면 '새 버전이 있어요' 안내, min보다 낮으면 AI 창·과제 추천을 막고 새로 설치하게 한다.
     연결 프로그램을 새로 배포할 때 latest와 min을 같이 올린다 */
  connector: { latest: '0.2.1', min: '0.2.1' },   // 기획자 결정(12/11): 최신이 아니면 무조건 업데이트 — min을 latest와 같이 올린다
  demoPassword: 'demo1234'   /* 시연용 데모 계정 공통 비밀번호(900_seed_demo.sql) — 운영 전환 때 데모 버튼과 함께 없앤다 */
};
