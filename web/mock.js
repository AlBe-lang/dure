/* 예시 화면용 가짜 데이터. 실제 버전에서는 각 CLI의 출력이 이 모양으로 바뀌어 들어온다. */
window.MOCK = {
  home: "~/에이전트작업",

  /* 이 컴퓨터에서 찾은 편집기 (실제 버전: PATH와 /Applications에서 찾음) */
  editors: [{ id: "vscode", name: "VS Code" }, { id: "cursor", name: "Cursor" }],

  /* 이 컴퓨터에서 찾은 에이전트 (실제 버전: PATH와 ACP 레지스트리에서 찾음) */
  agents: [
    { id: "claude",   name: "Claude Code", cmd: "claude",   link: "stream-json", color: "#d08350", installed: true },
    { id: "codex",    name: "Codex",       cmd: "codex",    link: "app-server", color: "#4f948c", installed: true },
    { id: "gemini",   name: "Gemini CLI",  cmd: "gemini",   link: "ACP",      color: "#7b68e0", installed: true },
    { id: "kimi",     name: "Kimi CLI",    cmd: "kimi",     link: "ACP",      color: "#c25e86", installed: true },
    { id: "opencode", name: "OpenCode",    cmd: "opencode", link: "ACP",      color: "#8a6d1f", installed: false }
  ],

  existingFolders: [
    "~/에이전트작업/동네빵집-홈페이지",
    "~/에이전트작업/가게-메뉴-사진정리",
    "~/에이전트작업/가계부-정리",
    "~/Documents/모임-안내문"
  ],

  reportHtml: `<!doctype html><html lang="ko"><meta charset="utf-8"><style>
    body{font-family:system-ui,sans-serif;margin:0;color:#2b2420;background:#fffaf3}
    header{padding:40px 28px;background:#6b4226;color:#fff}
    h1{margin:0;font-size:28px} p{margin:6px 0 0;opacity:.85}
    section{padding:24px 28px} h2{font-size:18px;margin:0 0 12px}
    ul{list-style:none;padding:0;margin:0;display:grid;gap:10px}
    li{display:flex;justify-content:space-between;border-bottom:1px solid #eadfce;padding-bottom:8px}
  </style><header><h1>밀알 베이커리</h1><p>매일 아침 7시, 갓 구운 빵</p></header>
  <section><h2>오늘의 메뉴</h2><ul>
  <li><span>소금빵</span><b>3,200원</b></li><li><span>쌀 바게트</span><b>4,500원</b></li>
  <li><span>무화과 깜빠뉴</span><b>6,800원</b></li></ul></section>
  <section><h2>찾아오는 길</h2><p>정류장에서 걸어서 3분</p></section></html>`,

  /* 프로젝트: 고른 대화끼리만 같이 일한다 */
  groups: [
    { id: "g1", name: "동네빵집 홈페이지", way: "split", maker: "p1", color: "#c26877", folder: "~/에이전트작업/동네빵집-홈페이지" }
  ],

  panes: [
    {
      id: "p1", updated: "14:32", agent: "claude", folder: "~/에이전트작업/동네빵집-홈페이지", group: "g1",
      status: "waiting", tokens: 4120,
      messages: [
        { who: "me", text: "우리 빵집 소개 홈페이지 만들어줘. 메뉴랑 찾아오는 길 들어가게." },
        { who: "agent", blocks: [
          { type: "text", md: "좋아요. 한 페이지짜리 소개 홈페이지로 만들게요. 이런 순서로 진행해요." },
          { type: "flow", steps: [
            { t: "메뉴와 가격 정리", s: "done" },
            { t: "페이지 뼈대 만들기", s: "done" },
            { t: "디자인 입히기", s: "doing" },
            { t: "휴대폰 화면 확인", s: "todo" }
          ]},
          { type: "files", items: [
            { name: "index.html", change: "새로 만듦" },
            { name: "menu.json", change: "새로 만듦" }
          ], preview: true }
        ]},
        { who: "agent", blocks: [
          { type: "handoff", dir: "in", other: "codex", text: "가격 표기를 3,200원처럼 쉼표 있는 모양으로 통일해 주세요." },
          { type: "text", md: "Codex 의견대로 가격 표기를 고칠게요." }
        ]},
        { who: "agent", blocks: [
          { type: "permission", id: "perm1", danger: false,
            title: "필요한 부품을 설치해도 될까요?",
            plain: "화면을 예쁘게 꾸미는 데 필요한 부품을 인터넷에서 내려받아 이 폴더 안에 설치해요. 다른 폴더는 건드리지 않아요.",
            cmd: "npm install" }
        ]}
      ]
    },
    {
      id: "p2", updated: "14:20", agent: "codex", folder: "~/에이전트작업/동네빵집-홈페이지", group: "g1",
      status: "done", tokens: 1880,
      messages: [
        { who: "me", text: "Claude가 만든 메뉴 부분 검토해줘." },
        { who: "agent", blocks: [
          { type: "text", md: "메뉴 파일을 읽어봤어요. **고칠 점 2개, 좋은 점 1개**예요. 파일은 고치지 않았어요." },
          { type: "table", head: ["무엇", "상태", "설명"], rows: [
            ["가격 표기", "고칠 점", "3200원과 3,200원이 섞여 있어요"],
            ["휴대폰 화면", "고칠 점", "메뉴 이름이 길면 줄이 넘쳐요"],
            ["사진 설명", "좋아요", "모든 사진에 설명 글이 있어요"]
          ]},
          { type: "handoff", dir: "out", other: "claude", text: "가격 표기를 3,200원처럼 쉼표 있는 모양으로 통일해 주세요." }
        ]}
      ]
    },
    {
      id: "p3", updated: "13:58", agent: "gemini", folder: "~/에이전트작업/가게-메뉴-사진정리", group: null, title: "메뉴 사진 이름 정리",
      status: "waiting", tokens: 2950,
      messages: [
        { who: "me", text: "사진 폴더 정리해줘. 종류별로 나누고 겹치는 건 알려줘." },
        { who: "agent", blocks: [
          { type: "text", md: "사진 **126장**을 종류별로 나눴어요." },
          { type: "bars", unit: "장", items: [
            { t: "식빵·바게트", v: 48 }, { t: "케이크", v: 31 },
            { t: "가게 내부", v: 22 }, { t: "겹치는 사진", v: 14 }, { t: "기타", v: 11 }
          ]}
        ]},
        { who: "agent", blocks: [
          { type: "permission", id: "perm2", danger: true,
            title: "겹치는 사진 14장을 지워도 될까요?",
            plain: "똑같은 사진이 두 번씩 있어서 하나씩 지우려고 해요. 지운 파일은 휴지통으로 가지 않고 바로 사라져요.",
            cmd: "rm 사진/IMG_0412.jpg … (14개)" }
        ]}
      ]
    },
    {
      id: "p4", updated: "11:05", agent: "kimi", folder: "~/에이전트작업/가계부-정리", group: null, title: "가계부 월별 합계",
      status: "done", tokens: 1310,
      messages: [
        { who: "me", text: "이번 달 가계부 엑셀에서 많이 쓴 항목 알려줘." },
        { who: "agent", blocks: [
          { type: "text", md: "11월 지출을 항목별로 모았어요. **식비**가 가장 많아요." },
          { type: "bars", unit: "만원", items: [
            { t: "식비", v: 62 }, { t: "교통", v: 18 }, { t: "통신", v: 9 }, { t: "기타", v: 14 }
          ]}
        ]}
      ]
    }
  ],

  /* 메시지를 보내면 돌아올 가짜 답. 목록에 없는 에이전트는 default */
  replies: {
    codex: [
      { type: "text", md: "확인했어요. 바뀐 부분을 읽고 **의견만** 드릴게요." },
      { type: "table", head: ["무엇", "상태", "설명"], rows: [["요청한 부분", "좋아요", "문제가 보이지 않아요"]] }
    ],
    gemini: [
      { type: "text", md: "정리해 봤어요." },
      { type: "bars", unit: "개", items: [{ t: "처리함", v: 9 }, { t: "남음", v: 3 }] }
    ],
    default: [
      { type: "text", md: "알겠어요. 바로 진행할게요." },
      { type: "flow", steps: [
        { t: "요청 이해하기", s: "done" }, { t: "작업하기", s: "doing" }, { t: "결과 보여드리기", s: "todo" }
      ]}
    ]
  },

  rules: "- 항상 한국어로, 쉬운 말로 설명해 주세요.\n- 무엇을 했는지 끝에 짧게 정리해 주세요.\n- 단계가 있으면 흐름도(flow), 숫자 비교는 막대(bars)로 보여 주세요.\n- 보고서용 HTML은 내가 요청할 때만 만들어 주세요.\n- 작업 폴더 밖의 파일은 건드리지 마세요."
};
