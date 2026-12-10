-- 보드온 추가 021 — AX기획팀 테스트 계정의 초기 비밀번호를 모두 같게 설정 (2026-12-10)
-- 사용법: 아래 '여기에_초기_비밀번호' 자리에 정할 비밀번호(8자 이상)를 적고 SQL Editor에서 실행한다.
--         비밀번호를 적은 채로 이 파일을 저장·커밋하지 않는다(저장소가 공개). 실행한 뒤에는 자리 글자로 되돌린다.
-- 비밀번호는 bf 해시로만 저장된다. 로그인한 뒤 각자 '비밀번호 변경'으로 바꿀 수 있다.
-- 스키마 boardon 안의 계정 비밀번호만 바꾼다. 다른 값(이름·역할·소속)은 건드리지 않는다.
do $$
declare
  pw  text := '여기에_초기_비밀번호';
  ids text[] := array[
    'kseby@mnservice.co.kr',      -- 김강섭(팀장)
    'jeongrim.go@mnservice.co.kr',-- 고정림
    'judy0426@mnservice.co.kr',   -- 김명재
    'bayy1216@mnservice.co.kr',   -- 손홍석
    'syj921@mnservice.co.kr',     -- 신용재
    'ohmin@mnservice.co.kr',      -- 오민
    'withtak@mnservice.co.kr',    -- 탁형석
    'hjy@mnservice.co.kr',        -- 허재영
    '201710033'                   -- 노완순 — 본인 비밀번호도 바뀜. 빼려면 이 줄과 위 줄 끝 쉼표를 지운다
  ];
  n int;
begin
  if pw = '여기에_초기_비밀번호' or length(pw) < 8 then
    raise exception '초기 비밀번호를 8자 이상으로 적어 주세요';
  end if;
  update boardon.account
     set password_hash = extensions.crypt(pw, extensions.gen_salt('bf'))
   where login_id = any(ids);
  get diagnostics n = row_count;
  raise notice '비밀번호를 바꾼 계정: %개 (목록 %개)', n, array_length(ids, 1);
end $$;

-- 확인: 대상 계정이 다 있는지(비밀번호는 보이지 않음)
select login_id, name, role, is_active
  from boardon.account
 where login_id in ('kseby@mnservice.co.kr','jeongrim.go@mnservice.co.kr','judy0426@mnservice.co.kr',
                    'bayy1216@mnservice.co.kr','syj921@mnservice.co.kr','ohmin@mnservice.co.kr',
                    'withtak@mnservice.co.kr','hjy@mnservice.co.kr','201710033')
 order by name;
