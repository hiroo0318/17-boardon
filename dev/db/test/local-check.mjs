// 로컬 임시 Postgres(PGlite)에서 보드온 SQL 적용·시나리오 점검
import { readFileSync } from 'node:fs';
const base = '/private/tmp/claude-501/s/042190948403/scratchpad/pgtest/node_modules/@electric-sql/pglite/dist/';
const { PGlite } = await import(base + 'index.js');
const { pgcrypto } = await import(base + 'contrib/pgcrypto.js');
const dir = process.argv[2];

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema extensions; create extension pgcrypto schema extensions;
  create schema boardon;`);
for (const f of ['001_tables.sql','002_auth.sql','003_cards_kpi.sql','004_weekly.sql','005_ai_mcp.sql','009_grants.sql','011_weekly_views.sql','900_seed_demo.sql']) {
  try { await db.exec(readFileSync(dir + '/' + f, 'utf8')); console.log('OK', f); }
  catch (e) { console.log('FAIL', f, e.message, e.position ?? ''); process.exit(1); }
}

const hdr = async (h) => db.exec(`set request.headers = '${JSON.stringify(h)}'`);
const rpc = async (sql, params = []) => { try { return (await db.query(sql, params)).rows[0]; } catch (e) { console.log("ERROR", e.message, e.where ?? "", "|", sql); process.exit(1); } };
const login = async (id) => { await hdr({}); const r = await rpc(`select boardon.login($1,'demo1234') j`, [id]); await hdr({ 'x-boardon-session': r.j.token }); return r.j.account; };
const expectErr = async (label, sql, params = []) => {
  try { await db.query(sql, params); console.log('✗ 막혀야 하는데 통과:', label); }
  catch (e) { console.log('✓ 막힘:', label, '→', e.message); }
};

// 정리 시점을 이미 지난 것으로: 이번 주 월요일 00:00
await db.exec(`update boardon.close_setting set weekday = 1, close_time = '00:00'`);
const ws = (await rpc(`select boardon._week_start((now() at time zone 'Asia/Seoul')::date) d`)).d;
const wsS = ws.toISOString().slice(0,10);

await expectErr('로그인 실패', `select boardon.login('member1','wrong')`);
await hdr({}); await expectErr('세션 없이 카드 목록', `select boardon.list_cards(current_date)`);

const m1 = await login('member1');
console.log('member1 카드 수:', (await rpc(`select json_array_length(boardon.list_cards($1)) n`, [wsS])).n);
const nc = (await rpc(`select boardon.save_card(null, $1::json) c`, [JSON.stringify({ kind:'plan', work_group:'plan_dev', title:'테스트 계획' })])).c;
console.log('새 계획:', nc.kind, nc.status, nc.target_date);
const mv = (await rpc(`select boardon.move_card($1,'done') c`, [nc.id])).c;
console.log('한 일로:', mv.kind, mv.status, mv.done_date, !!mv.moved_at);
await expectErr('빈 제목', `select boardon.save_card(null, '{"kind":"plan","work_group":"plan_dev","title":"  "}'::json)`);
await expectErr('남의 과제 연결', `select boardon.save_card(null, json_build_object('kind','plan','work_group','plan_dev','title','x','task_id',(select id from boardon.kpi_task where level='team' limit 1)))`);
await expectErr('담당자가 팀 위클리 확정', `select boardon.confirm_team_weekly($1::uuid, $2::date)`, [m1.team_id, wsS]);
const tvm = (await rpc(`select boardon.get_team_weekly($1::uuid,$2::date) j`, [m1.team_id, wsS])).j;
console.log('담당자 팀 위클리: 항목', tvm.items.length, '상세 보임?', tvm.items.some(i => i.detail), 'state', tvm.state);
const otherTeam = (await rpc(`select id from boardon.org_unit where name='개발팀'`)).id;
await expectErr('담당자가 옆 팀 위클리', `select boardon.get_team_weekly($1::uuid,$2::date)`, [otherTeam, wsS]);

// 본부 확정 — 팀 미확정이면 막힘
const dh = await login('div1');
await expectErr('미확정 팀 있는데 본부 확정', `select boardon.confirm_division_weekly($1::uuid,$2::date)`, [dh.division_id, wsS]);

// 두 팀장 확정
const l1 = await login('lead1');
const t1 = (await rpc(`select boardon.get_team_weekly($1::uuid,$2::date) j`, [l1.team_id, wsS])).j;
console.log('팀장 팀 위클리: 항목', t1.items.length, '상세 보임?', t1.items.some(i => i.detail));
await rpc(`select boardon.edit_team_item($1::uuid,$2::date,$3::uuid,'done','고친 문장',null,false)`, [l1.team_id, wsS, t1.items[0].card_id]);
const c1 = (await rpc(`select boardon.confirm_team_weekly($1::uuid,$2::date) j`, [l1.team_id, wsS])).j;
console.log('팀 확정:', c1.state, '고친 문장 반영?', c1.items.some(i => i.title === '고친 문장'));
const l2 = await login('lead2');
await rpc(`select boardon.confirm_team_weekly($1::uuid,$2::date)`, [l2.team_id, wsS]);

await login('div1');
const dv = (await rpc(`select boardon.confirm_division_weekly($1::uuid,$2::date) j`, [dh.division_id, wsS])).j;
console.log('본부 확정:', dv.state, '항목', dv.items.length, '본부장 본인 기록 포함?', dv.items.some(i => i.team_id === null));

await login('lead1');
await expectErr('본부 확정 중 팀 확정 취소', `select boardon.unconfirm_team_weekly($1::uuid,$2::date)`, [l1.team_id, wsS]);

await login('member4');   // 다른 본부 담당자 — 전사 정리는 볼 수 있음
const cw = (await rpc(`select boardon.get_company_weekly($1::date) j`, [wsS])).j;
console.log('전사 정리(타 본부 담당자): 확정 본부', cw.divisions.filter(d => d.confirmed_at).length, '항목', cw.items.length,
  '플랫폼사업본부 열기 가능?', cw.divisions.find(d => d.name === '플랫폼사업본부').can_open);
await expectErr('타 본부 위클리 직접 조회', `select boardon.get_division_weekly($1::uuid,$2::date)`, [dh.division_id, wsS]);

await login('div1');
await rpc(`select boardon.unconfirm_division_weekly($1::uuid,$2::date)`, [dh.division_id, wsS]);
await login('member4');
const cw2 = (await rpc(`select boardon.get_company_weekly($1::date) j`, [wsS])).j;
console.log('본부 확정 취소 뒤 전사 항목:', cw2.items.length);
await login('lead1');
const un = (await rpc(`select boardon.unconfirm_team_weekly($1::uuid,$2::date) j`, [l1.team_id, wsS])).j;
console.log('본부 취소 뒤 팀 확정 취소:', un.state);

// AI 요약 작업 흐름
await rpc(`select boardon.request_summary('team',$1::uuid,$2::date)`, [l1.team_id, wsS]);
await db.exec(`insert into boardon.connector(name, token_hash) values ('시연 PC', boardon._sha('conn-test'))`);
await hdr({ 'x-boardon-connector': 'conn-test' });
const job = (await rpc(`select boardon.connector_claim_job() j`)).j;
console.log('작업 가져감:', job.scope, job.state);
await rpc(`select boardon.connector_finish_job($1::uuid, '{"tasks":[{"task":"과제 2","text":"요약 문장"}]}'::json, null)`, [job.id]);
await login('lead1');
const ts = (await rpc(`select boardon.get_team_weekly($1::uuid,$2::date) j`, [l1.team_id, wsS])).j;
console.log('요약 상태:', ts.summary_status, JSON.stringify(ts.summary));

// MCP 키
await login('member1');
const key = (await rpc(`select boardon.issue_mcp_key() j`)).j.key;
await hdr({ 'x-boardon-key': key });
const ad = (await rpc(`select boardon.mcp_add_card($1::json) j`, [JSON.stringify({ kind:'done', title:'협력사 회신 메일', source:{ type:'sent_mail', url:'mail://1', summary:'요건 회신' } })])).j;
console.log('MCP add_card:', ad.result, ad.card.creation_method);
const ad2 = (await rpc(`select boardon.mcp_add_card($1::json) j`, [JSON.stringify({ kind:'done', title:'협력사 회신 메일', source:{ type:'sent_mail', url:'mail://1' } })])).j;
console.log('MCP 같은 원문 다시:', ad2.result);
await expectErr('MCP로 키 재발급', `select boardon.issue_mcp_key()`);
await login('member1'); await rpc(`select boardon.issue_mcp_key()`);
await hdr({ 'x-boardon-key': key });
await expectErr('재발급 전 키로 호출', `select boardon.list_cards(current_date)`);

await login('member1');
const st = (await rpc(`select boardon.my_mcp_status() j`)).j;
console.log('업로드 이력:', st.uploads.length, '키 끝자리:', st.key.last4);

// 직접 테이블 접근 차단(anon)
await db.exec(`set role anon`);
await expectErr('anon 이 card 테이블 직접 읽기', `select * from boardon.card`);
await expectErr('anon 이 내부 함수 호출', `select boardon._team_of(gen_random_uuid())`);
const okLogin = await db.query(`select boardon.demo_accounts() j`).then(() => true).catch(e => e.message);
console.log('anon 이 demo_accounts 호출:', okLogin);
await db.exec(`reset role`);
console.log('끝');
