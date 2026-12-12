/* MCP 서버용 연결 설정 — resources/js/config.js와 같은 공개 값만(secret key 금지) */
module.exports = {
  supabaseUrl: process.env.BOARDON_SUPABASE_URL || 'https://hzzfjsgaajlrflnezcmk.supabase.co',
  publishableKey: process.env.BOARDON_PUBLISHABLE_KEY || 'sb_publishable_WEKt2QYNWtPWzQNkWbmypA_NR8LXWq-',
  schema: 'boardon'
};
