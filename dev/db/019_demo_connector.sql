-- 보드온 추가 019 — 위클리 AI 요약을 맡을 시연 PC의 연결 프로그램 토큰 발급(한 번만 실행)
-- 결과 칸에 나오는 token 값을 그 PC의 ~/.boardon/connector.json "summaryToken"에 넣는다. 값은 DB에 해시로만 남고 다시 볼 수 없다.
-- 다시 발급하려면 이 파일을 또 실행하고, 이전 토큰은 아래 주석의 update로 폐기한다.
--   update boardon.connector set revoked_at = now() where name = '시연 PC' and revoked_at is null;
with t as (select 'bc_' || boardon._token() as tok),
     ins as (insert into boardon.connector(name, token_hash, purpose)
             select '시연 PC', boardon._sha(tok), 'summary' from t returning id)
select t.tok as token from t, ins;
