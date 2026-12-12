/* 보드온 연결 설정 — 공개 키만 둔다(secret key 금지) */
window.BOARDON_CONFIG = {
  supabaseUrl: 'https://hzzfjsgaajlrflnezcmk.supabase.co',
  publishableKey: 'sb_publishable_WEKt2QYNWtPWzQNkWbmypA_NR8LXWq-',
  schema: 'boardon',
  /* 연결 프로그램 최신·최소 버전은 downloads/version.json 한 곳에 둔다 — 사이트와 연결 프로그램이 같이 읽는다 */
  demoPassword: 'demo1234'   /* 시연용 데모 계정 공통 비밀번호(900_seed_demo.sql) — 운영 전환 때 데모 버튼과 함께 없앤다 */
};
