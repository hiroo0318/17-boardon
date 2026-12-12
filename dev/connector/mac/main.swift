/* 보드온 연결 (Mac 메뉴 막대 앱)
 * 사이트 안 AI 창의 말을 이 Mac의 Claude Code(본인 계정)로 실행하고 답을 돌려준다. 터미널 없이 메뉴 막대에서 돈다.
 *
 * - 이 Mac이 사이트에 접속해 본인 요청만 가져간다(2초마다). 사이트가 PC로 접속하지 않는다.
 * - 본인 연결 키(사이트 > AI 연동에서 발급)로 들어간다. 설정 파일: ~/.boardon/connector.json (Node 판과 같은 파일)
 * - 대화는 사이트에 남지 않고(전달 즉시 삭제), CLI도 세션을 저장하지 않는다(--no-session-persistence).
 *   이어지는 대화는 앱이 켜져 있는 동안 메모리에만 둔다.
 * - CLI 권한: 기본 도구(파일·명령 실행 등)는 모두 끄고(--tools ""), allowedTools에 적은 MCP 도구만 허용,
 *   그 밖은 묻지 않고 거절(--permission-mode dontAsk).
 * - summaryToken이 있으면 위클리 AI 요약 요청도 처리한다(시연 PC 한 대).
 *
 * 빌드: ./build.sh  → build/BoardOn Connector.app
 */
import AppKit
import ServiceManagement

let APP_VERSION = "0.2.3"
let SITE_URL = "https://17-boardon-web.vercel.app"
/* 공개 값(사이트 config.js와 같음 — secret key 아님) */
let DEF_SUPABASE = "https://hzzfjsgaajlrflnezcmk.supabase.co"
let DEF_PUBLISHABLE = "sb_publishable_WEKt2QYNWtPWzQNkWbmypA_NR8LXWq-"
let DEF_MCP = "https://17-boardon-web.vercel.app/mcp"

let ENV = ProcessInfo.processInfo.environment
let BOARDON_HOME = ENV["BOARDON_HOME"] ?? (NSHomeDirectory() + "/.boardon")
let CONFIG_FILE = ENV["BOARDON_CONFIG"] ?? (BOARDON_HOME + "/connector.json")
let LOG_FILE = BOARDON_HOME + "/connector.log"
let WORK_DIR = BOARDON_HOME + "/work"
let MCP_FILE = BOARDON_HOME + "/mcp-boardon.json"
let fm = FileManager.default
/* 사내 로컬 MCP — Claude 데스크톱 앱에 등록된 것을 그대로 불러온다(키·토큰은 데스크톱 앱 설정에서 읽어 이 PC의 임시 설정에만 둔다) */
let DESKTOP_CONFIG = NSHomeDirectory() + "/Library/Application Support/Claude/claude_desktop_config.json"
let DEF_IMPORT = ["naverworks-mail", "mcp-atlassian-jira", "mcp-atlassian-skmns"]
/* 허용 도구 — 메일은 조회만(보내기 없음), Jira·위키는 조회 + 올리기(만들기·수정·댓글). 지우기·옮기기는 넣지 않는다 */
let DEF_TOOLS = [
  "mcp__boardon",
  "mcp__naverworks-mail__list_mail_folders", "mcp__naverworks-mail__list_mails", "mcp__naverworks-mail__count_unread_mails", "mcp__naverworks-mail__get_mail",
  "mcp__mcp-atlassian-jira__jira_search", "mcp__mcp-atlassian-jira__jira_get_issue", "mcp__mcp-atlassian-jira__jira_get_project_issues",
  "mcp__mcp-atlassian-jira__jira_get_all_projects", "mcp__mcp-atlassian-jira__jira_get_transitions", "mcp__mcp-atlassian-jira__jira_get_worklog",
  "mcp__mcp-atlassian-jira__jira_create_issue", "mcp__mcp-atlassian-jira__jira_update_issue", "mcp__mcp-atlassian-jira__jira_add_comment",
  "mcp__mcp-atlassian-skmns__confluence_search", "mcp__mcp-atlassian-skmns__confluence_get_page", "mcp__mcp-atlassian-skmns__confluence_get_page_children",
  "mcp__mcp-atlassian-skmns__confluence_get_space_page_tree", "mcp__mcp-atlassian-skmns__confluence_get_comments", "mcp__mcp-atlassian-skmns__confluence_get_labels",
  "mcp__mcp-atlassian-skmns__confluence_create_page", "mcp__mcp-atlassian-skmns__confluence_update_page", "mcp__mcp-atlassian-skmns__confluence_add_comment"
]

// MARK: - 기록 (~/.boardon/connector.log — 대화 내용은 남기지 않고 글자 수만)
let logQueue = DispatchQueue(label: "boardon.log")
func log(_ s: String) {
  let f = DateFormatter(); f.dateFormat = "MM-dd HH:mm:ss"
  let line = f.string(from: Date()) + " " + s + "\n"
  FileHandle.standardError.write(Data(line.utf8))
  logQueue.async {
    try? fm.createDirectory(atPath: BOARDON_HOME, withIntermediateDirectories: true)
    if let a = try? fm.attributesOfItem(atPath: LOG_FILE), let n = a[.size] as? NSNumber, n.intValue > 1_000_000 {
      try? fm.removeItem(atPath: LOG_FILE + ".old"); try? fm.moveItem(atPath: LOG_FILE, toPath: LOG_FILE + ".old")
    }
    if let h = FileHandle(forWritingAtPath: LOG_FILE) { h.seekToEndOfFile(); h.write(Data(line.utf8)); h.closeFile() }
    else { fm.createFile(atPath: LOG_FILE, contents: Data(line.utf8)) }
  }
}

struct Msg: Error { let s: String; init(_ s: String) { self.s = s } }

// MARK: - 설정
struct Config {
  var raw: [String: Any]
  func s(_ k: String) -> String? {
    let v = (raw[k] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
    return (v?.isEmpty ?? true) ? nil : v
  }
  func n(_ k: String, _ d: Int) -> Int { (raw[k] as? NSNumber)?.intValue ?? d }
  var key: String? { s("key") }
  var pcName: String { s("pcName") ?? Host.current().localizedName ?? "내 Mac" }
  var supabaseUrl: String { s("supabaseUrl") ?? DEF_SUPABASE }
  var publishableKey: String { s("publishableKey") ?? DEF_PUBLISHABLE }
  var mcpUrl: String { s("mcpUrl") ?? DEF_MCP }
  var claudePath: String { s("claudePath") ?? "claude" }
  var model: String? { s("model") }
  var summaryToken: String? { s("summaryToken") }
  var allowedTools: [String] { let a = (raw["allowedTools"] as? [String]) ?? []; return a.isEmpty ? DEF_TOOLS : a }
  var importMcp: [String] { (raw["importMcp"] as? [String]) ?? DEF_IMPORT }
  var pollMs: Int { max(1000, n("pollMs", 2000)) }          // 대화·추천이 오가는 동안(최근 1분) 묻는 간격
  var idlePollMs: Int { max(pollMs, n("idlePollMs", 10000)) }  // 0.2.3: 평소 묻는 간격 — 사이트 '연결됨' 기준(20초) 안
  var timeoutSec: Int { max(30, n("timeoutSec", 180)) }
  var keepTurns: Int { max(1, n("keepTurns", 10)) }

  static func load() -> Config {
    guard let d = fm.contents(atPath: CONFIG_FILE),
          let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return Config(raw: [:]) }
    return Config(raw: o)
  }
  func save() throws {
    try fm.createDirectory(atPath: (CONFIG_FILE as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
    var r = raw
    if r["cli"] == nil { r["cli"] = "claude" }
    let d = try JSONSerialization.data(withJSONObject: r, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
    try d.write(to: URL(fileURLWithPath: CONFIG_FILE), options: .atomic)
    try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: CONFIG_FILE)
  }
  /// 설정에 문제가 있으면 사람이 읽을 이유
  var problem: String? {
    guard let k = key else { return "연결 키가 없어요" }
    if k.range(of: "^swb_[A-Za-z0-9]{16,}$", options: .regularExpression) == nil { return "연결 키 형식이 달라요 — swb_로 시작하는 값 전체를 붙여 넣으세요" }
    if let c = s("cli"), c != "claude" { return "지금은 Claude Code만 지원해요" }
    if allowedTools.contains(where: { $0.range(of: "^mcp__[A-Za-z0-9_-]+(__[A-Za-z0-9_*-]+)?$", options: .regularExpression) == nil }) {
      return "allowedTools에는 MCP 도구만 적을 수 있어요"
    }
    if let t = summaryToken, t.range(of: "^bc_[A-Za-z0-9]{16,}$", options: .regularExpression) == nil { return "위클리 요약 토큰 형식이 달라요 — bc_로 시작하는 값" }
    return nil
  }
}

// MARK: - 프로그램 실행
struct RunResult { let code: Int32; let out: String; let err: String; let timedOut: Bool }
func runProcess(_ exe: String, _ args: [String], cwd: String? = nil, env: [String: String]? = nil, timeout: Double) -> RunResult {
  let p = Process()
  p.executableURL = URL(fileURLWithPath: exe); p.arguments = args
  if let cwd = cwd { p.currentDirectoryURL = URL(fileURLWithPath: cwd) }
  if let env = env { p.environment = env }
  let o = Pipe(), e = Pipe()
  p.standardOutput = o; p.standardError = e; p.standardInput = FileHandle.nullDevice
  let done = DispatchSemaphore(value: 0)
  p.terminationHandler = { _ in done.signal() }
  do { try p.run() } catch { return RunResult(code: -1, out: "", err: error.localizedDescription, timedOut: false) }
  var outD = Data(), errD = Data()
  let g = DispatchGroup()
  g.enter(); DispatchQueue.global().async { outD = o.fileHandleForReading.readDataToEndOfFile(); g.leave() }
  g.enter(); DispatchQueue.global().async { errD = e.fileHandleForReading.readDataToEndOfFile(); g.leave() }
  var to = false
  if done.wait(timeout: .now() + timeout) == .timedOut {
    to = true; p.terminate()
    if done.wait(timeout: .now() + 5) == .timedOut { kill(p.processIdentifier, SIGKILL); done.wait() }
  }
  _ = g.wait(timeout: .now() + 10)
  return RunResult(code: p.terminationStatus, out: String(decoding: outD, as: UTF8.self), err: String(decoding: errD, as: UTF8.self), timedOut: to)
}

/// 메뉴 막대 앱은 터미널의 PATH를 받지 못하므로, 로그인 셸에서 PATH를 한 번 읽어 온다.
func loginShellPath() -> String {
  let shell = ENV["SHELL"] ?? "/bin/zsh"
  let r = runProcess(shell, ["-ilc", "printf '__BOARDON__%s__BOARDON__' \"$PATH\""], timeout: 15)
  guard let a = r.out.range(of: "__BOARDON__"),
        let b = r.out.range(of: "__BOARDON__", range: a.upperBound..<r.out.endIndex) else { return "" }
  return String(r.out[a.upperBound..<b.lowerBound])
}

func kstToday() -> String {
  let f = DateFormatter(); f.timeZone = TimeZone(identifier: "Asia/Seoul"); f.dateFormat = "yyyy-MM-dd"
  return f.string(from: Date())
}
func systemPrompt() -> String {
  [
    "너는 보드온(전사 업무 관리 사이트) 안의 AI 창이다. 사용자는 이 사이트에 로그인한 본인이고, 너는 그 사람 PC의 Claude Code로 실행된다.",
    "오늘은 \(kstToday())(한국 시간)이다.",
    "- 사용자가 한 일·계획을 적고 등록을 부탁하면 정리해서 boardon MCP의 add_card로 바로 올린다. 확인을 따로 묻지 않는다. 한 일은 done, 계획은 plan.",
    "- 과제 연결이 필요하면 list_my_tasks로 과제 id를 찾는다. 맞는 과제가 없으면 과제 없이 올린다.",
    "- 보드온 카드 지우기(delete_card)는 사용자가 이번 말에서 지워 달라고 분명히 했을 때만 한다. 어떤 카드인지 헷갈리면 지우지 말고 묻는다.",
    "- 메일은 읽기만 한다. 보내지 않는다.",
    "- Jira·위키(Confluence)에 올리기(이슈·페이지 만들기, 수정, 댓글)는 사용자가 이번 말에서 분명히 부탁했을 때만 한다. 올린 뒤에는 무엇을 어디에 올렸는지와 링크를 알려 준다. 지우기·옮기기는 하지 않는다.",
    "- 올린 뒤에는 무엇을 올렸는지(구분·제목·날짜, 중복이면 기존 카드)를 짧게 알려 준다.",
    "- 한국어로, 짧고 쉽게 답한다. 답은 평문으로 쓰고 마크다운 기호(**, #, 표)는 쓰지 않는다."
  ].joined(separator: "\n")
}

// MARK: - 위클리 요약 형식
let SUM_RULE: [String: (field: String?, shape: String)] = [
  "team": ("team_task_id", "[{\"task_id\": \"<items의 team_task_id 값, 과제가 없으면 null>\", \"text\": \"그 과제의 이번 주 요약 1~3문장\"}]"),
  "division": ("division_task_id", "[{\"task_id\": \"<items의 division_task_id 값, 과제가 없으면 null>\", \"text\": \"그 과제의 이번 주 요약 1~3문장\"}]"),
  "company": (nil, "{\"divisions\": [{\"division_id\": \"<divisions의 division_id>\", \"text\": \"그 본부의 이번 주 요약 2~4문장\"}], \"issues\": [{\"text\": \"전사가 알아야 할 이슈 한 줄\", \"note\": \"어느 본부·과제인지\"}]}")
]
func summaryPrompt(_ job: [String: Any]) throws -> String {
  let scope = job["scope"] as? String ?? ""
  guard let r = SUM_RULE[scope] else { throw Msg("알 수 없는 요약 범위: \(scope)") }
  let name = ["team": "팀", "division": "본부", "company": "전사"][scope] ?? scope
  let input = job["input"] ?? NSNull()
  let inputText = (try? JSONSerialization.data(withJSONObject: input, options: [.fragmentsAllowed])).map { String(decoding: $0, as: UTF8.self) } ?? "null"
  return [
    "아래 JSON은 보드온 \(name) 위클리(\(job["week_start"] as? String ?? "") 주)의 기록이다.",
    r.field != nil
      ? "- items를 \(r.field!)별로 묶어, 과제마다 한 줄 요약을 만든다. excluded가 true인 항목은 뺀다. 과제가 없는 항목은 task_id null(기타·일상 업무)로 묶는다."
      : "- 확정된 본부(confirmed_at이 있는 divisions)만 본부별로 요약하고, 전사가 알아야 할 이슈를 고른다.",
    "- 기록에 없는 내용은 지어내지 않는다. 진척률(%) 표현은 쓰지 않는다. 한국어, 짧고 쉬운 문장.",
    "- 답은 다른 말 없이 JSON 하나만: " + r.shape,
    "", inputText
  ].joined(separator: "\n")
}
func parseLooseJson(_ t: String) throws -> Any {
  let m = t.replacingOccurrences(of: "```json", with: "").replacingOccurrences(of: "```", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
  guard let a = m.firstIndex(where: { $0 == "[" || $0 == "{" }),
        let b = m.lastIndex(where: { $0 == "]" || $0 == "}" }), a <= b,
        let v = try? JSONSerialization.jsonObject(with: Data(String(m[a...b]).utf8)) else { throw Msg("JSON이 없음") }
  return v
}
func checkShape(_ scope: String, _ v: Any) throws -> Any {
  if scope == "company" {
    guard var o = v as? [String: Any], o["divisions"] is [Any] else { throw Msg("형식이 다름") }
    if !(o["issues"] is [Any]) { o["issues"] = [Any]() }
    return o
  }
  guard let arr = v as? [[String: Any]], arr.allSatisfy({ $0["text"] is String }) else { throw Msg("형식이 다름") }
  return arr.map { x -> [String: Any] in
    let id = (x["task_id"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    return ["task_id": id.map { $0 as Any } ?? NSNull(), "text": x["text"] as! String]
  }
}

struct RpcError: Error { let code: String?; let message: String }

/* 버전 비교 — "0.2.1" 꼴. 음수면 a가 낮다 */
func cmpVer(_ a: String, _ b: String) -> Int {
  let x = a.split(separator: ".").map { Int($0) ?? 0 }, y = b.split(separator: ".").map { Int($0) ?? 0 }
  for i in 0..<3 { let d = (i < x.count ? x[i] : 0) - (i < y.count ? y[i] : 0); if d != 0 { return d } }
  return 0
}

// MARK: - 앱
@MainActor
final class App: NSObject, NSApplicationDelegate, NSMenuDelegate {
  let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  let http = URLSession(configuration: .ephemeral)
  var cfg = Config.load()
  var childEnv: [String: String] = ENV
  var envReady = false
  var claudeExe: String?
  var cliOk: Bool?
  var online = false
  var lastErr: String?
  var working = 0
  var loop: Task<Void, Never>?
  var queue: [(conv: String, text: String, kind: String)] = []
  var busy = false, sumBusy = false
  var activeUntil = Date.distantPast   // 0.2.3: 이 시각까지는 빠르게(pollMs) 묻는다
  var lastSumCheck = Date.distantPast
  var sumErr: String?
  var convs: [String: (turns: [(u: String, a: String)], at: Date)] = [:]
  var lastCliCheck = Date.distantPast
  var sigSrc: DispatchSourceSignal?
  var quitting = false
  var askedSetup = false, installing = false
  var imported: [String] = []
  var latest: String?, minVer: String?, toldVer: String?   // 사이트의 downloads/version.json
  var lastVerCheck = Date.distantPast
  var outdated: Bool { latest.map { cmpVer(APP_VERSION, $0) < 0 } ?? false }
  var mustUpdate: Bool { minVer.map { cmpVer(APP_VERSION, $0) < 0 } ?? false }

  /* 새 버전 확인 — 30분마다. 최신이 아니면 메뉴에 '새 버전 받기'(기획자 결정 12/11: 최신이 아니면 무조건 업데이트) */
  func checkVersion() async {
    guard let url = URL(string: SITE_URL + "/downloads/version.json") else { return }
    var q = URLRequest(url: url); q.timeoutInterval = 10; q.cachePolicy = .reloadIgnoringLocalCacheData
    guard let (d, _) = try? await http.data(for: q),
          let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any], let l = o["latest"] as? String else { return }
    latest = l; minVer = o["min"] as? String
    if outdated && toldVer != l {
      toldVer = l
      log("새 버전 \(l)이 있어요 — 메뉴의 '새 버전 받기'로 업데이트하세요" + (mustUpdate ? " (업데이트해야 AI 창을 쓸 수 있어요)" : ""))
    }
    refreshIcon()
  }

  func applicationDidFinishLaunching(_ n: Notification) {
    if let id = Bundle.main.bundleIdentifier, NSRunningApplication.runningApplications(withBundleIdentifier: id).count > 1 {
      NSApp.terminate(nil); return
    }
    if offerMove() { return }
    installEditMenu()
    let m = NSMenu(); m.delegate = self; item.menu = m
    signal(SIGTERM, SIG_IGN)
    let s = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    s.setEventHandler { NSApp.terminate(nil) }; s.resume(); sigSrc = s
    log("보드온 연결 \(APP_VERSION) 시작")
    refreshIcon()
    Task {
      await prepareEnv()
      if cfg.problem != nil && cfg.key == nil { showSetup() } else { start() }
    }
  }

  /* 응용 프로그램 폴더가 아닌 곳(다운로드·DMG)에서 켜면 옮길지 묻는다. 옮기면 그쪽에서 다시 켜고 true.
     연결 키·설정은 ~/.boardon에 있어 그대로 남는다. 개발 빌드(dev/connector/mac/build)는 묻지 않는다 */
  func offerMove() -> Bool {
    let src = Bundle.main.bundlePath, home = NSHomeDirectory()
    if src.hasPrefix("/Applications/") || src.hasPrefix(home + "/Applications/") || src.contains("/dev/connector/mac/build/") { return false }
    let a = NSAlert(); a.messageText = "응용 프로그램 폴더로 옮길까요?"
    a.informativeText = "보드온 연결은 응용 프로그램 폴더에 두고 써요. 그래야 사이트의 '연결 프로그램 켜기'와 '로그인할 때 자동으로 켜기'가 잘 동작해요.\n\n옮긴 뒤에는 받은 파일을 지워도 돼요. 연결 키와 설정은 그대로 남아요."
    a.addButton(withTitle: "옮기기"); a.addButton(withTitle: "그대로 쓰기")
    NSApp.activate(ignoringOtherApps: true)
    guard a.runModal() == .alertFirstButtonReturn else { return false }
    for dir in ["/Applications", home + "/Applications"] {
      let dst = dir + "/BoardOn Connector.app"
      do {
        try? fm.createDirectory(atPath: dir, withIntermediateDirectories: true)
        if fm.fileExists(atPath: dst) { try fm.trashItem(at: URL(fileURLWithPath: dst), resultingItemURL: nil) }   // 예전 버전은 휴지통으로
        try fm.copyItem(atPath: src, toPath: dst)
        // 다운로드 폴더에서 바로 켠 원본은 휴지통으로(macOS가 임시 위치에서 켠 경우·DMG는 남는다 — 직접 지우면 됨)
        if !src.contains("/AppTranslocation/") && !src.hasPrefix("/Volumes/") { try? fm.trashItem(at: URL(fileURLWithPath: src), resultingItemURL: nil) }
        log("응용 프로그램 폴더로 옮김: \(dst)")
        // 이미 '그래도 열기'로 연 앱이라 옮긴 쪽은 다시 묻지 않게 받은 파일 표시를 지우고 1초 뒤 다시 켠다
        let p = Process(); p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = ["-c", "/usr/bin/xattr -dr com.apple.quarantine \"$0\" 2>/dev/null; sleep 1; /usr/bin/open \"$0\"", dst]
        try p.run()
        quitting = true; NSApp.terminate(nil); return true
      } catch { log("✗ \(dir)로 옮기지 못함: \(error.localizedDescription)") }
    }
    let f = NSAlert(); f.messageText = "옮기지 못했어요"
    f.informativeText = "Finder에서 'BoardOn Connector'를 응용 프로그램 폴더로 직접 끌어 옮겨 주세요. 지금은 이 자리에서 켜요."
    f.runModal(); return false
  }

  /* 사이트의 '연결 프로그램 켜기'(boardon://open) — 꺼져 있으면 macOS가 앱을 켜고, 켜져 있으면 바로 다시 연결 */
  func application(_ application: NSApplication, open urls: [URL]) {
    log("사이트에서 켜기 요청")
    if envReady && !online { start() }
  }

  /* 편집 메뉴가 있어야 입력 칸에서 ⌘V(붙여 넣기)가 된다 — 메뉴 막대 앱이라 화면엔 안 보임 */
  func installEditMenu() {
    let main = NSMenu(), editItem = NSMenuItem(); main.addItem(editItem)
    let edit = NSMenu(title: "Edit")
    edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
    edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    editItem.submenu = edit; NSApp.mainMenu = main
  }

  func prepareEnv() async {
    let shellPath = await Task.detached { loginShellPath() }.value
    var parts = shellPath.split(separator: ":").map(String.init)
    let h = NSHomeDirectory()
    for d in [h + "/.local/bin", h + "/.claude/local", "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"] where !parts.contains(d) {
      parts.append(d)
    }
    childEnv = ENV; childEnv["PATH"] = parts.joined(separator: ":")
    envReady = true
  }
  func findClaude() -> String? {
    let p = cfg.claudePath
    if p.contains("/") { let x = (p as NSString).expandingTildeInPath; return fm.isExecutableFile(atPath: x) ? x : nil }
    for d in (childEnv["PATH"] ?? "").split(separator: ":") {
      let x = "\(d)/\(p)"; if fm.isExecutableFile(atPath: x) { return x }
    }
    return nil
  }
  func writeMcpConfig() {
    try? fm.createDirectory(atPath: WORK_DIR, withIntermediateDirectories: true)
    var servers: [String: Any] = ["boardon": ["type": "http", "url": cfg.mcpUrl, "headers": ["Authorization": "Bearer " + (cfg.key ?? "")]]]
    imported = []
    if let d = fm.contents(atPath: DESKTOP_CONFIG), let c = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
       let all = c["mcpServers"] as? [String: Any] {
      for n in cfg.importMcp { if let v = all[n] { servers[n] = v; imported.append(n) } }
    }
    let o: [String: Any] = ["mcpServers": servers]
    if let d = try? JSONSerialization.data(withJSONObject: o, options: [.prettyPrinted, .withoutEscapingSlashes]) {
      fm.createFile(atPath: MCP_FILE, contents: d, attributes: [.posixPermissions: 0o600])
    }
  }

  // MARK: 돌기
  func start() {
    loop?.cancel(); loop = nil
    cfg = Config.load(); online = false; lastErr = nil; sumErr = nil
    if let p = cfg.problem { log("설정 필요: \(p)"); refreshIcon(); return }
    writeMcpConfig()
    claudeExe = findClaude()
    log("PC: \(cfg.pcName), 불러온 MCP: \(imported.isEmpty ? "없음" : imported.joined(separator: ", ")), 허용 도구 \(cfg.allowedTools.count)개" + (cfg.summaryToken != nil ? ", 위클리 요약 처리: 켬" : ""))
    loop = Task {
      await checkCli()
      while !Task.isCancelled {
        await tick()
        let fast = busy || !queue.isEmpty || Date() < activeUntil
        try? await Task.sleep(nanoseconds: UInt64(fast ? cfg.pollMs : cfg.idlePollMs) * 1_000_000)
      }
    }
  }

  func checkCli() async {
    lastCliCheck = Date()
    claudeExe = findClaude()
    guard let exe = claudeExe else {
      if cliOk != false { log("✗ Claude Code를 찾지 못했어요") }
      cliOk = false; refreshIcon()
      if !askedSetup && !installing { askedSetup = true; offerInstall() }
      return
    }
    let env = childEnv
    let r = await Task.detached { runProcess(exe, ["auth", "status", "--json"], env: env, timeout: 20) }.value
    let was = cliOk
    if let j = (try? JSONSerialization.jsonObject(with: Data(r.out.utf8))) as? [String: Any] { cliOk = (j["loggedIn"] as? Bool) ?? false }
    else { cliOk = r.code == 0 }
    if was != cliOk { log(cliOk == true ? "✓ Claude Code 로그인됨" : "✗ Claude Code 로그인 필요") }
    if cliOk == true { installing = false }
    refreshIcon()
    if cliOk == false && !askedSetup && !installing { askedSetup = true; offerLogin() }
  }

  /* Claude Code가 없으면 설치부터 로그인까지 이 앱이 이어서 해 준다(터미널 창에 진행 상황이 보임) */
  func offerInstall() {
    let a = NSAlert()
    a.messageText = "Claude Code를 설치할까요?"
    a.informativeText = "AI 창은 이 Mac의 Claude Code(터미널용 claude 명령)로 동작해요. Claude 데스크톱 앱과는 따로예요.\n\n[설치]를 누르면 터미널 창이 열려 공식 설치 명령을 실행하고, 이어서 로그인 화면(브라우저)을 띄워요. 본인 계정으로 로그인하면 끝나요."
    a.addButton(withTitle: "설치"); a.addButton(withTitle: "나중에")
    NSApp.activate(ignoringOtherApps: true)
    if a.runModal() == .alertFirstButtonReturn { installClaude() }
  }
  func offerLogin() {
    let a = NSAlert()
    a.messageText = "Claude Code 로그인이 필요해요"
    a.informativeText = "[로그인]을 누르면 브라우저에서 본인 Claude 계정으로 로그인해요. 처음 한 번만 하면 돼요."
    a.addButton(withTitle: "로그인"); a.addButton(withTitle: "나중에")
    NSApp.activate(ignoringOtherApps: true)
    if a.runModal() == .alertFirstButtonReturn { loginClaude() }
  }
  func installClaude() {
    installing = true
    let f = BOARDON_HOME + "/claude-install.command"
    let body = """
    #!/bin/zsh
    echo '보드온 연결 — Claude Code 설치'
    echo
    if ! curl -fsSL https://claude.ai/install.sh | bash; then
      echo
      echo '설치하지 못했어요. 회사 네트워크·보안 프로그램이 막았을 수 있어요. 창을 닫고 보드온 메뉴의 Claude Code 설치를 다시 눌러 보세요.'
      exit 1
    fi
    export PATH="$HOME/.local/bin:$PATH"
    echo
    echo '설치 끝 — 이제 로그인해요. 브라우저가 열리면 본인 Claude 계정으로 로그인하세요.'
    claude auth login
    echo
    echo '끝났어요. 이 창을 닫으세요. 보드온 연결이 곧 다시 확인합니다.'

    """
    fm.createFile(atPath: f, contents: Data(body.utf8), attributes: [.posixPermissions: 0o700])
    NSWorkspace.shared.open(URL(fileURLWithPath: f))
    log("Claude Code 설치 시작")
    lastCliCheck = Date().addingTimeInterval(-15)
  }

  func rpc(_ fn: String, _ body: [String: Any], connector: Bool = false) async throws -> Any? {
    guard let url = URL(string: cfg.supabaseUrl + "/rest/v1/rpc/" + fn) else { throw RpcError(code: nil, message: "주소 오류") }
    var q = URLRequest(url: url); q.httpMethod = "POST"; q.timeoutInterval = 20
    q.setValue(cfg.publishableKey, forHTTPHeaderField: "apikey")
    q.setValue("application/json", forHTTPHeaderField: "Content-Type")
    q.setValue("boardon", forHTTPHeaderField: "Content-Profile")
    q.setValue("boardon", forHTTPHeaderField: "Accept-Profile")
    if connector { q.setValue(cfg.summaryToken ?? "", forHTTPHeaderField: "x-boardon-connector") }
    else { q.setValue(cfg.key ?? "", forHTTPHeaderField: "x-boardon-key") }
    q.httpBody = try JSONSerialization.data(withJSONObject: body)
    let (d, resp) = try await http.data(for: q)
    let st = (resp as? HTTPURLResponse)?.statusCode ?? 0
    let obj = d.isEmpty ? nil : try? JSONSerialization.jsonObject(with: d, options: [.fragmentsAllowed])
    if !(200..<300).contains(st) {
      let m = (obj as? [String: Any])?["message"] as? String
      throw RpcError(code: m, message: m ?? "HTTP \(st)")
    }
    return obj is NSNull ? nil : obj
  }

  func tick() async {
    if Date().timeIntervalSince(lastVerCheck) > 1800 { lastVerCheck = Date(); Task { await checkVersion() } }
    if Date().timeIntervalSince(lastCliCheck) > (cliOk == true ? 300 : 30) { await checkCli() }
    do {
      let got = try await rpc("pc_pull", ["p_pc_name": cfg.pcName, "p_cli": "claude", "p_cli_ok": cliOk.map { $0 as Any } ?? NSNull(), "p_caps": "suggest ver=\(APP_VERSION) os=mac"])
      if lastErr != nil { log("✓ 사이트에 다시 연결됐어요") }
      if !online || lastErr != nil { if !online && lastErr == nil { log("✓ 사이트에 연결됨") }; online = true; lastErr = nil; refreshIcon() }
      if let arr = got as? [[String: Any]], !arr.isEmpty {
        activeUntil = Date().addingTimeInterval(60)
        for m in arr { if let c = m["conv"] as? String, let t = m["text"] as? String { queue.append((c, t, m["kind"] as? String ?? "text")) } }
        Task { await work() }
      }
      if cfg.summaryToken != nil && !sumBusy && Date().timeIntervalSince(lastSumCheck) * 1000 >= Double(cfg.idlePollMs) - 500 {
        lastSumCheck = Date(); sumBusy = true; Task { await summaryTick(); sumBusy = false }
      }
    } catch let e as RpcError {
      fail(e.code == "AUTH_REQUIRED" ? "연결 키가 맞지 않거나 폐기됐어요" : e.message)
    } catch {
      if !Task.isCancelled { fail("사이트에 연결하지 못했어요 — 인터넷 연결을 확인하세요") }
    }
  }
  func fail(_ msg: String) {
    if msg != lastErr { log("✗ " + msg) }
    online = false; lastErr = msg; refreshIcon()
  }

  // MARK: AI 창
  func promptFor(_ conv: String, _ text: String) -> String {
    guard let s = convs[conv], !s.turns.isEmpty else { return text }
    let hist = s.turns.map { "사용자: \($0.u)\nAI: \($0.a)" }.joined(separator: "\n\n")
    return "[지금까지 이 창의 대화]\n\(hist)\n\n[이번 말]\n\(text)"
  }
  func remember(_ conv: String, _ u: String, _ a: String) {
    var s = convs[conv] ?? (turns: [], at: Date())
    s.turns.append((u, a)); while s.turns.count > cfg.keepTurns { s.turns.removeFirst() }
    s.at = Date(); convs[conv] = s
    let cut = Date().addingTimeInterval(-30 * 60); convs = convs.filter { $0.value.at > cut }
  }

  func work() async {
    if busy { return }
    busy = true
    while !queue.isEmpty {
      let m = queue.removeFirst()
      working += 1; refreshIcon()
      if m.kind == "suggest" {
        log("← 과제 추천 요청")
        _ = try? await rpc("pc_reply", ["p_conv": m.conv, "p_kind": "working", "p_text": "내 PC의 Claude Code가 과제를 찾고 있어요…"])
        let a = await suggest(m.text)
        do { _ = try await rpc("pc_reply", ["p_conv": m.conv, "p_kind": a.kind, "p_text": a.text]) }
        catch { log("✗ 결과 보내기 실패: \((error as? RpcError)?.message ?? error.localizedDescription)") }
        log("→ 과제 추천 보냄 (\(a.kind))")
        working -= 1; refreshIcon()
        continue
      }
      log("← 받은 말 (\(m.text.count)자)")
      _ = try? await rpc("pc_reply", ["p_conv": m.conv, "p_kind": "working", "p_text": "내 PC의 Claude Code가 처리하고 있어요…"])
      let a = await ask(m.conv, m.text)
      if a.kind == "text" { remember(m.conv, m.text, a.text) }
      do { _ = try await rpc("pc_reply", ["p_conv": m.conv, "p_kind": a.kind, "p_text": a.text]) }
      catch { log("✗ 답 보내기 실패: \((error as? RpcError)?.message ?? error.localizedDescription)") }
      log("→ 답 보냄 (\(a.kind))")
      working -= 1; refreshIcon()
    }
    busy = false; activeUntil = Date().addingTimeInterval(60)   // 답한 뒤 이어지는 말도 빨리 받는다
  }

  func ask(_ conv: String, _ text: String) async -> (kind: String, text: String) {
    guard let exe = claudeExe ?? findClaude() else {
      return ("error", "이 PC에서 Claude Code를 찾지 못했어요. Claude Code를 설치한 뒤 다시 보내 주세요.")
    }
    var args = ["-p", promptFor(conv, text), "--output-format", "json", "--no-session-persistence",
                "--tools", "", "--permission-mode", "dontAsk", "--allowedTools", cfg.allowedTools.joined(separator: ","),
                "--mcp-config", MCP_FILE, "--append-system-prompt", systemPrompt(),
                "--setting-sources", "project,local"]   // 내 전역 설정(훅·플러그인)은 읽지 않는다
    /* 보드온 MCP만 쓰면 내 PC의 다른 MCP는 띄우지 않는다(문서 폴더 접근 창 방지). 메일·Jira 도구를 허용했을 때만 불러온다 */
    args.append("--strict-mcp-config")   // 이 앱이 만든 MCP 설정(보드온 + 불러온 사내 MCP)만 쓴다
    if let m = cfg.model { args += ["--model", m] }
    let a2 = args, env = childEnv, t = Double(cfg.timeoutSec)
    let r = await Task.detached { runProcess(exe, a2, cwd: WORK_DIR, env: env, timeout: t) }.value
    let j = (try? JSONSerialization.jsonObject(with: Data(r.out.utf8))) as? [String: Any]
    if let j = j, let res = j["result"] as? String, (j["is_error"] as? Bool) != true { return ("text", res) }
    var why = (j?["result"] as? String) ?? r.err.split(separator: "\n").suffix(3).joined(separator: " ")
    if why.isEmpty { why = r.timedOut ? "시간 초과" : "종료 코드 \(r.code)" }
    if why.range(of: "log ?in|login|auth", options: [.regularExpression, .caseInsensitive]) != nil {
      cliOk = false; refreshIcon()
      return ("error", "이 PC의 Claude Code가 로그인돼 있지 않아요. 메뉴 막대의 보드온 아이콘 > 'Claude Code 로그인'으로 로그인한 뒤 다시 보내 주세요.")
    }
    if why.range(of: "limit|usage", options: [.regularExpression, .caseInsensitive]) != nil {
      return ("error", "Claude 사용 한도에 닿았어요. 잠시 뒤 다시 보내 주세요. (\(why.prefix(120)))")
    }
    return ("error", "답을 만들지 못했어요: \(why.prefix(300))")
  }

  /* 과제 AI 추천 — 사이트(DB)가 만든 요청 글을 도구·MCP 없이 돌려 결과 글을 그대로 돌려준다 */
  func suggest(_ text: String) async -> (kind: String, text: String) {
    guard let exe = claudeExe ?? findClaude() else { return ("error", "이 PC에서 Claude Code를 찾지 못했어요.") }
    var args = ["-p", text, "--output-format", "json", "--no-session-persistence", "--tools", "",
                "--strict-mcp-config", "--permission-mode", "dontAsk", "--setting-sources", "project,local"]
    if let m = cfg.model { args += ["--model", m] }
    let a2 = args, env = childEnv, t = Double(cfg.timeoutSec)
    let r = await Task.detached { runProcess(exe, a2, cwd: WORK_DIR, env: env, timeout: t) }.value
    let j = (try? JSONSerialization.jsonObject(with: Data(r.out.utf8))) as? [String: Any]
    if let j = j, let res = j["result"] as? String, (j["is_error"] as? Bool) != true { return ("suggest", res) }
    var why = (j?["result"] as? String) ?? r.err.split(separator: "\n").suffix(3).joined(separator: " ")
    if why.isEmpty { why = r.timedOut ? "시간 초과" : "종료 코드 \(r.code)" }
    if why.range(of: "log ?in|login|auth", options: [.regularExpression, .caseInsensitive]) != nil {
      cliOk = false; refreshIcon(); return ("error", "이 PC의 Claude Code가 로그인돼 있지 않아요. 로그인한 뒤 다시 눌러 주세요.")
    }
    if why.range(of: "limit|usage", options: [.regularExpression, .caseInsensitive]) != nil {
      return ("error", "Claude 사용 한도에 닿았어요. 잠시 뒤 다시 눌러 주세요.")
    }
    return ("error", "과제를 찾지 못했어요: \(why.prefix(200))")
  }

  // MARK: 위클리 AI 요약
  func summaryTick() async {
    do {
      if let job = try await rpc("connector_claim_job", [:], connector: true) as? [String: Any] { await summarize(job) }
      sumErr = nil
    } catch let e as RpcError {
      if e.code != sumErr { log(e.code == "CONNECTOR_AUTH" ? "✗ 위클리 요약 토큰이 맞지 않아요 — 요약은 건너뛰어요" : "✗ 요약 요청 확인 실패: \(e.message)") }
      sumErr = e.code
    } catch {}
  }
  func summarize(_ job: [String: Any]) async {
    let scope = job["scope"] as? String ?? ""
    log("← 요약 요청 (\(scope), \(job["week_start"] as? String ?? ""))")
    working += 1; refreshIcon()
    var out: Any = NSNull(), error: Any = NSNull()
    do {
      guard let exe = claudeExe ?? findClaude() else { throw Msg("Claude Code를 찾지 못함") }
      var args = ["-p", try summaryPrompt(job), "--output-format", "json", "--no-session-persistence", "--tools", "",
                  "--strict-mcp-config", "--permission-mode", "dontAsk", "--setting-sources", "project,local"]
      if let m = cfg.model { args += ["--model", m] }
      let a2 = args, env = childEnv, t = Double(cfg.timeoutSec)
      let r = await Task.detached { runProcess(exe, a2, cwd: WORK_DIR, env: env, timeout: t) }.value
      guard let j = (try? JSONSerialization.jsonObject(with: Data(r.out.utf8))) as? [String: Any] else {
        throw Msg(String(r.err.suffix(200)).isEmpty ? "응답 없음" : String(r.err.suffix(200)))
      }
      if (j["is_error"] as? Bool) == true { throw Msg(String(String(describing: j["result"] ?? "").prefix(200))) }
      out = try checkShape(scope, try parseLooseJson(j["result"] as? String ?? ""))
    } catch let e as Msg { error = "summary_failed: " + e.s }
    catch let e { error = "summary_failed: " + e.localizedDescription }
    do { _ = try await rpc("connector_finish_job", ["p_job": job["id"] ?? NSNull(), "p_output": out, "p_error": error], connector: true) }
    catch { log("✗ 요약 돌려주기 실패: \((error as? RpcError)?.message ?? error.localizedDescription)") }
    log("→ 요약 " + ((error as? String).map { "실패 (\($0))" } ?? "보냄"))
    working -= 1; refreshIcon()
  }

  // MARK: 메뉴 막대
  var statusLine: String {
    if let p = cfg.problem { return "설정 필요 — \(p)" }
    if let e = lastErr { return "연결 안 됨 — \(e)" }
    if !online { return "연결하는 중…" }
    if working > 0 { return "AI 요청 처리 중…" }
    if mustUpdate { return "업데이트 필요 — 새 버전 \(latest ?? "")을 받아 설치하세요" }
    if cliOk == false { return claudeExe == nil ? "연결됨 — Claude Code가 없어요" : "연결됨 — Claude Code 로그인 필요" }
    return "연결됨 — 사이트에서 AI 창을 쓸 수 있어요"
  }
  func refreshIcon() {
    let name: String
    if cfg.problem != nil || lastErr != nil || cliOk == false || (online && mustUpdate) { name = "exclamationmark.bubble" }
    else if !online { name = "bubble.left" }
    else if working > 0 { name = "ellipsis.bubble.fill" }
    else { name = "bubble.left.and.bubble.right.fill" }
    let img = NSImage(systemSymbolName: name, accessibilityDescription: "보드온 연결")
    img?.isTemplate = true
    item.button?.image = img
    item.button?.title = img == nil ? "보드온" : ""
    item.button?.toolTip = "보드온 연결 — " + statusLine
  }

  func menuNeedsUpdate(_ menu: NSMenu) {
    menu.removeAllItems()
    func info(_ t: String) { let i = NSMenuItem(title: t, action: nil, keyEquivalent: ""); i.isEnabled = false; menu.addItem(i) }
    func act(_ t: String, _ s: Selector, on: Bool? = nil) {
      let i = NSMenuItem(title: t, action: s, keyEquivalent: ""); i.target = self
      if let on = on { i.state = on ? .on : .off }
      menu.addItem(i)
    }
    let head = NSMenuItem(title: "보드온 연결", action: nil, keyEquivalent: ""); head.isEnabled = false
    head.attributedTitle = NSAttributedString(string: "보드온 연결", attributes: [.font: NSFont.boldSystemFont(ofSize: 13)])
    menu.addItem(head)
    info(statusLine)
    info("버전 \(APP_VERSION)" + (outdated ? " · 새 버전 \(latest ?? "") 있어요" : (latest != nil ? " (최신)" : "")))
    if outdated { act("새 버전 받기…", #selector(getUpdate)) }
    if cfg.problem == nil { info("PC 이름: \(cfg.pcName)") }
    if cfg.problem == nil { info("쓸 수 있는 곳: 보드온" + (imported.contains("naverworks-mail") ? " · 메일(조회)" : "") + (imported.contains("mcp-atlassian-jira") ? " · Jira" : "") + (imported.contains("mcp-atlassian-skmns") ? " · 위키" : "")) }
    if cfg.summaryToken != nil { info("위클리 AI 요약 처리: 켬") }
    if cfg.problem == nil && cliOk == false { act(claudeExe == nil ? "Claude Code 설치…" : "Claude Code 로그인…", #selector(loginClaude)) }
    menu.addItem(.separator())
    act("보드온 사이트 열기", #selector(openSite))
    act(cfg.key == nil ? "연결 설정…" : "연결 키·PC 이름 바꾸기…", #selector(showSetup))
    act("로그인할 때 자동으로 켜기", #selector(toggleLogin), on: loginItemOn)
    let more = NSMenuItem(title: "더 보기", action: nil, keyEquivalent: ""); let sub = NSMenu()
    for (t, s) in [("위클리 요약 토큰…", #selector(showToken)), ("기록 보기", #selector(openLog)), ("다시 연결", #selector(reconnect))] as [(String, Selector)] {
      let i = NSMenuItem(title: t, action: s, keyEquivalent: ""); i.target = self; sub.addItem(i)
    }
    let ver = NSMenuItem(title: "버전 \(APP_VERSION)", action: nil, keyEquivalent: ""); ver.isEnabled = false; sub.addItem(ver)
    more.submenu = sub; menu.addItem(more)
    menu.addItem(.separator())
    act("보드온 연결 끝내기", #selector(quit))
  }

  @objc func openSite() { NSWorkspace.shared.open(URL(string: SITE_URL)!) }
  /* 새 버전 받기 — 브라우저로 받고, 바꿔 설치하는 순서를 보여 준다. 연결 키·설정은 ~/.boardon에 남는다 */
  @objc func getUpdate() {
    NSWorkspace.shared.open(URL(string: SITE_URL + "/downloads/boardon-connector-mac.dmg")!)
    let a = NSAlert(); a.messageText = "새 버전 \(latest ?? "")을 받고 있어요"
    a.informativeText = "1. 이 앱을 끝내요(아래 '지금 끝내기')\n2. 다운로드 폴더에서 받은 파일(.dmg)을 열어요\n3. 열린 창에서 'BoardOn Connector'를 '응용 프로그램'으로 끌어 놓아요 — 물으면 '대치'\n4. 응용 프로그램 폴더에서 열어요. '열지 않음'이 뜨면 '완료'를 누르고 시스템 설정 › 개인정보 보호 및 보안 아래쪽의 '그래도 열기'\n\n받은 파일은 지워도 돼요. 연결 키와 설정은 그대로 남아요."
    a.addButton(withTitle: "지금 끝내기"); a.addButton(withTitle: "나중에")
    NSApp.activate(ignoringOtherApps: true)
    if a.runModal() == .alertFirstButtonReturn { quit() }
  }
  @objc func openLog() {
    if !fm.fileExists(atPath: LOG_FILE) { fm.createFile(atPath: LOG_FILE, contents: Data()) }
    NSWorkspace.shared.open(URL(fileURLWithPath: LOG_FILE))
  }
  @objc func reconnect() { log("다시 연결"); lastCliCheck = .distantPast; start() }
  @objc func quit() { NSApp.terminate(nil) }

  func alert(_ title: String, _ text: String) {
    let a = NSAlert(); a.messageText = title; a.informativeText = text
    NSApp.activate(ignoringOtherApps: true); a.runModal()
  }

  @objc func loginClaude() {
    guard let exe = claudeExe ?? findClaude() else { offerInstall(); return }
    /* 로그인은 브라우저로 한 번 — 터미널 창은 로그인 안내를 띄우는 데만 쓴다 */
    let f = BOARDON_HOME + "/claude-login.command"
    let q = "'" + exe.replacingOccurrences(of: "'", with: "'\\''") + "'"
    let body = "#!/bin/zsh\n\(q) auth login\necho\necho '로그인이 끝났으면 이 창을 닫으세요. 보드온 연결이 곧 다시 확인합니다.'\n"
    fm.createFile(atPath: f, contents: Data(body.utf8), attributes: [.posixPermissions: 0o700])
    NSWorkspace.shared.open(URL(fileURLWithPath: f))
    lastCliCheck = Date().addingTimeInterval(-25)   // 몇 초 뒤 다시 확인
  }

  func fieldView(_ rows: [(String, NSTextField)], extra: NSView? = nil) -> NSView {
    let w: CGFloat = 360, rowH: CGFloat = 50
    let h = CGFloat(rows.count) * rowH + (extra != nil ? 26 : 0)
    let v = NSView(frame: NSRect(x: 0, y: 0, width: w, height: h))
    var y = h
    for (label, field) in rows {
      y -= 20; let l = NSTextField(labelWithString: label); l.frame = NSRect(x: 0, y: y, width: w, height: 18); v.addSubview(l)
      y -= 26; field.frame = NSRect(x: 0, y: y, width: w, height: 24); v.addSubview(field)
      y -= 4
    }
    if let e = extra { e.frame = NSRect(x: 0, y: 0, width: w, height: 20); v.addSubview(e) }
    return v
  }

  @objc func showSetup() {
    let first = cfg.key == nil
    let a = NSAlert()
    a.messageText = first ? "보드온 연결 시작하기" : "보드온 연결 설정"
    a.informativeText = "보드온 사이트 > 관리 > AI 연동에서 발급한 '내 연결 키'를 붙여 넣으세요."
    let key = NSTextField(); key.placeholderString = "swb_…"; key.stringValue = cfg.key ?? ""
    let pc = NSTextField(); pc.stringValue = cfg.pcName
    let auto = NSButton(checkboxWithTitle: "Mac에 로그인하면 자동으로 켜기", target: nil, action: nil)
    auto.state = (first || loginItemOn) ? .on : .off
    a.accessoryView = fieldView([("연결 키", key), ("PC 이름 (사이트 AI 창에 보여요)", pc)], extra: auto)
    a.addButton(withTitle: "저장"); a.addButton(withTitle: "취소")
    a.window.initialFirstResponder = key
    NSApp.activate(ignoringOtherApps: true)
    guard a.runModal() == .alertFirstButtonReturn else { refreshIcon(); return }
    var c = Config.load()
    c.raw["key"] = key.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    c.raw["pcName"] = pc.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    if let p = c.problem { alert("저장하지 않았어요", p); return }
    do { try c.save() } catch { alert("설정을 저장하지 못했어요", error.localizedDescription); return }
    if (auto.state == .on) != loginItemOn { setLoginItem(auto.state == .on) }
    log("설정 저장"); start()
  }

  @objc func showToken() {
    let a = NSAlert()
    a.messageText = "위클리 AI 요약 토큰"
    a.informativeText = "팀·본부·전사 위클리의 AI 요약을 이 Mac이 맡을 때만 넣어요(시연 PC 한 대). 관리자가 019를 실행해 받은 bc_로 시작하는 값입니다. 비우면 요약을 맡지 않아요."
    let t = NSTextField(); t.placeholderString = "bc_…"; t.stringValue = cfg.summaryToken ?? ""
    a.accessoryView = fieldView([("토큰", t)])
    a.addButton(withTitle: "저장"); a.addButton(withTitle: "취소")
    a.window.initialFirstResponder = t
    NSApp.activate(ignoringOtherApps: true)
    guard a.runModal() == .alertFirstButtonReturn else { return }
    var c = Config.load()
    let v = t.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    if v.isEmpty { c.raw.removeValue(forKey: "summaryToken") } else { c.raw["summaryToken"] = v }
    if let p = c.problem { alert("저장하지 않았어요", p); return }
    do { try c.save() } catch { alert("설정을 저장하지 못했어요", error.localizedDescription); return }
    log("위클리 요약 토큰 " + (v.isEmpty ? "지움" : "저장")); start()
  }

  // MARK: 로그인 시 자동 실행
  var loginItemOn: Bool { SMAppService.mainApp.status == .enabled }
  func setLoginItem(_ on: Bool) {
    do {
      if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
      log("로그인 시 자동 실행: " + (on ? "켬" : "끔"))
    } catch {
      if SMAppService.mainApp.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
      else { alert("자동 실행을 바꾸지 못했어요", "앱을 '응용 프로그램' 폴더로 옮긴 뒤 다시 해 보세요.\n(\(error.localizedDescription))") }
    }
  }
  @objc func toggleLogin() { setLoginItem(!loginItemOn) }

  // MARK: 끝내기 — 사이트에 '연결 안 됨'을 바로 알린다
  func applicationShouldTerminate(_ s: NSApplication) -> NSApplication.TerminateReply {
    if quitting || cfg.problem != nil { return .terminateNow }
    quitting = true; loop?.cancel()
    var replied = false
    let finish = { if !replied { replied = true; log("끝냄"); NSApp.reply(toApplicationShouldTerminate: true) } }
    Task { _ = try? await rpc("pc_bye", [:]); finish() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { finish() }
    return .terminateLater
  }
}

MainActor.assumeIsolated {
  let app = NSApplication.shared
  let delegate = App()
  app.delegate = delegate
  app.setActivationPolicy(.accessory)
  app.run()
}
