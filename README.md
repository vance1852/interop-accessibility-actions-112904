# 家居面板交互规程的可达性编译与焦点接续

同一组智能家居功能要同时落在触摸屏、方向键面板和朗读面板上。三者的可进入深度、
可执行动作不同；方向键面板还会把部分设备藏进折叠分组。本仓库提供一个交互规程语言、
把它编译成三类可达性结论的编译工具，以及可按注入资料试走正常/折叠/迟到路径的本地模拟面板。

使用 Node.js 24.22.2，依赖仅为标准库。

## 快速开始

```sh
node --test                       # 全部测试
node compile.mjs                  # 编译 fixtures/，输出检查报告
node compile.mjs examples/broken  # 缺陷示例：三类问题各命中一次
node simulate.mjs --list          # 列出当前组合下的屏幕
node simulate.mjs --target keys --condition both --steps "enter,next,enter,next"
node simulate.mjs --target voice --scenario late   # 迟到确认演示
node simulate.mjs --audit                          # 审计跨房间复用的短焦点号
```

## 交换约定

`fixtures/program.txt` 是源声明，`fixtures/records.json` 是对应的设备/业务记录。
两者都以原始字节参与 SHA-256 校验，清单在 `manifest.json`；任何字节改动都会在读取时
被拒绝。`readExchange()` 位于 `src/manifest.mjs`，`input.mjs` 是保留的最小读取入口。

记录字段：

- `targets.<name>`：面板能力。`depth` 是可进入层数（起始屏幕为第 1 层），`actions`
  是动作词汇。触摸用 `tap/back`，方向键用 `next/enter/back`，朗读用 `choose/confirm/back`。
- `conditions`：条件谓词的真假组合（`{id, awake, occupied}`）。分组与条目的 `when`
  引用谓词名；路由的 `condition` 也引用谓词名。
- `routes`：每个面板或分组一条，`next` 是可进入的子节点，`return` 是退出目标，
  `condition` 是该屏幕可见所依赖的谓词。根面板没有 `return`。
- `events`：实际呈现记录。`focusToken` 只在同一 `mount` 内有效；旧面板的短焦点号只由
  条目名生成，因此 `t7` 会在 `living/light` 与 `study/light` 之间复用——这正是要防的。
- `controls`：控件声明，`confirm` 标明是否需要确认。

## 规程语言

```
panel home {
 group living when awake {
   item light when awake; confirm close   # 动态出现条件 + 待确认
   item lamp; instant brighten            # 快捷操作
   group inner when occupied {            # 折叠分组
     item shelf; instant open
   }
 }
 back returns to home
 on voice confirm bind focused
}
```

- `group <name> when <predicate> { … }`：分组，`when` 决定它何时可见。
- `item <name> [when <predicate>] (confirm|instant) <intent>`：条目。`confirm` 为待确认，
  `instant` 为无需确认的快捷操作；`intent` 是同一动作的语义名。
- `back returns to <name>`：退出目标。面板级是必需的；分组级可选，缺省退回父屏幕。
- `on voice confirm bind focused`：朗读面板只确认当前朗读身份所指的对象。

同一父级下屏幕名必须唯一；条目名在其分组内唯一。

## 编译检查

`node compile.mjs [目录] [--json] [--strict] [--layout <target>] [--condition <组合>]`

命令按三类输出问题，并附「独立功能组」说明：

1. **只能到达但无法返回的焦点**（`focus-trap`）：某屏幕的进入层数超过目标面板的
   `depth`，或其退出路径在某个可见组合下断掉。
2. **只在特定可见组合下出现的死路**（`dead-end` / `conditional-dead-end`）：
   某组合下进入房间后既无可见条目也无可见子分组。只在部分组合发生时会单独标注。
3. **同一动作在目标面板上失去区分**（`action-collapse`）：同一房间内、同一 `intent`
   同时存在待确认与快捷条目；重排后若把它们并成一项，就会让用户确认自己没选过的动作。

「独立功能组」回答「某种面板如果不能保持必要的导航及确认，哪组功能可以独立使用」：
对每个面板列出仍能完成导航与确认的分组，以及被排除的分组缺少哪种能力。

### 重排小面板（layout.mjs）

- 允许省略当前不可用项：不可见分组、目标面板无确认能力时的待确认条目。
- 绝不允许把无需确认的快捷操作与待确认动作合并成一项：重排一项对一项，任何压并都会
  抛 `LayoutError`。
- 被省略项带原因返回，由命令行打印。

## 模拟与接续

`src/simulate.mjs` 是本地模拟面板：

- `pressNext/pressEnter/pressChoose/pressConfirm/pressBack` 驱动一次呈现。
- 每次呈现生成 `mount`，焦点号同时绑定房间与条目名（`identityToken(room, name)`）。
- 待确认消息进入队列；`pressConfirm` 必须用消息自身的 `mount` 与 `room` 定位。
  迟到时回到原房间和原操作，不会借用当前屏幕上的同名条目；缺信号时被拒绝并给出原因。

`src/continuity.mjs` 负责接续：

- `carryFocus` 依据上一面板实际呈现的页面、朗读身份与用户确认决定可携带焦点。
  跨房间即使有同名条目也不携带；未经确认不携带。
- `auditRecords` 找出跨房间复用的短焦点号，并回放其中的确认实际落在哪个房间。
- `replayLateConfirmation` 校验 `mount`、`room` 与焦点身份三者一致。

命令行：

```
node simulate.mjs [目录] --target <t> --condition <id> --steps "next,enter,choose:light,confirm,back"
node simulate.mjs [目录] --target voice --scenario late     # 迟到确认 + 错误解读对照
node simulate.mjs [目录] --target keys  --scenario rejected  # 当前可确认对象与被拒原因
node simulate.mjs [目录] --audit                             # 焦点号冲突与迟到回放
node simulate.mjs [目录] --continuation --from 1 --to 2      # 跨呈现可携带焦点判定
```

## 目录

```
src/parse.mjs       词法与语法解析（带行列定位）
src/model.mjs       语义模型与记录校验
src/targets.mjs     三种目标面板的能力定义
src/analyze.mjs     三类检查与独立功能组
src/layout.mjs      小面板焦点重排（省略但不合并）
src/identity.mjs    焦点号与朗读身份
src/continuity.mjs  焦点接续、迟到确认回放、审计
src/simulate.mjs    本地模拟面板状态机
src/manifest.mjs    原始字节读取与校验
compile.mjs         编译工具 CLI
simulate.mjs        模拟面板 CLI
examples/broken/    同时包含三类缺陷的示例资料
examples/nested/    嵌套折叠分组的正常示例
scripts/sync-manifest.mjs  核对后重写清单指纹
```
