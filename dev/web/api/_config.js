/* MCP 서버용 연결 설정 — resources/js/config.js와 같은 공개 값만(secret key 금지) */
module.exports = {
  supabaseUrl: process.env.BOARDON_SUPABASE_URL || 'https://ultrjuxpudxlfllovcqq.supabase.co',
  publishableKey: process.env.BOARDON_PUBLISHABLE_KEY || 'sb_publishable_972WNRyatAa2xYoRhKlc_A_uKxewYnB',
  schema: 'boardon'
};
