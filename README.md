# 工作室公开作品页（撤回不跳位修复版）

纯前端静态页 + 一个 Python 标准库服务器。公开作品目录、旧分享、客户交付是三个相互独立的入口；摄影师撤回已签样例 P1 时，正在阅读 P2 说明的访客不会发生页面跳动，撤回结论对所有独立访客会话即时生效，甲客户的独立交付通道不受影响。所有图片均为本地合成素材。

## 修复的问题（相对附件旧发布版）

1. **撤回 P1 不再重排整页、阅读位置不跳**：旧版直接 `remove()` 前方卡片且不补偿滚动，P2 说明在 390×844 视口中瞬间上跳 448px、移出视口。新版关闭浏览器原生 `overflow-anchor`，撤回时在同一帧内按被移除卡片的 margin-box 高度手动回卷，并在图片稳定后做亚像素校正。实测约 25 帧逐帧采样最大偏移 **0.00 CSS 像素**（题面上限 12px）。
2. **撤回以服务端状态为准，旧分享不再泄露 P1**：旧版撤回只写当前页 `localStorage`，且分享分支条件恒真，独立访客打开旧分享仍能看到 P1 原图与标题。新版撤回写入服务器内存状态，独立会话打开 `/?share=P1` 只显示“该宣传项已撤回或不可用”，公开 `/P1.png` 返回 **410 Gone**，分享预览 meta 同步移除 P1 标题。
3. **未获准的 P3 不进入任何公开视图**：`dist/catalog.json` 只含已签授权的 P1、P2；P3 待审素材放在 web 根之外的 `staging/`，HTTP 不可达，任何分享链接都显示不可用。
4. **沿用工作室独立客户交付**：甲客户经 `/client-session` 取得 HttpOnly 会话 Cookie 后，才能在 `/?delivery=P1` 查看 `/client/P1.png`；无会话返回 403，公开撤回不影响该通道。

## 目录结构

```
dist/                公开站点根（静态托管）
  index.html         单页骨架
  app.js             三入口路由、撤回滚动锚定、分享/交付渲染
  catalog.json       公开目录数据（仅已授权 P1/P2，无 P3）
  lab.json           演练配置（撤回接口 180ms 模拟延迟）
  P1.png / P2.png    已签授权的合成宣传图（160×110）
client-delivery/     甲客户交付素材，位于公开站点根之外
  P1.png             与公开 P1 同源文件，仅 /client/* 凭 Cookie 读取
staging/             尚未获准公开的待审素材（P3），不挂载任何静态路由
lab.py               开发/容器同一入口：静态托管 + 撤回状态 + 客户会话 API
verify/              Chromium 验收：accept.mjs、验收记录.md、results.json、shots/
Dockerfile / docker-compose.yml
```

## 本地启动

```bash
python lab.py dist
# 输出 http://127.0.0.1:<随机端口>，用 Chromium/Chrome 打开即可
```

固定端口：

```bash
python lab.py dist --host 0.0.0.0 --port 8000   # 打开 http://127.0.0.1:8000
```

重启本地服务即重置撤回演练（撤回状态只保存在进程内存中，不落盘）。

## Docker 一键启动

```bash
docker compose up --build
# 或：docker build -t studio-works . && docker run -p 8000:8000 studio-works
# 打开 http://localhost:8000
```

## 三个入口与测试“账号”

无登录体系；客户身份通过独立客户会话 Cookie 模拟。

| 入口 | 地址 | 说明 |
| --- | --- | --- |
| 公开目录 | `/` | 撤回前显示 P1、P2；右上角“模拟收到撤回（P1）”触发服务端撤回 |
| 作品分享 | `/?share=P1`、`/?share=P2` | 撤回后的旧分享只显示撤回提示；P2 分享始终不变 |
| 甲客户交付 | 先访问 `/client-session` 建立会话，再打开 `/?delivery=P1` | 无会话直接打开展示“客户交付不可用”，接口层返回 403 |

服务端接口：`GET /api/state`（撤回列表）、`GET /api/catalog`（公开目录）、`POST /api/withdraw`（撤回，body `{"id":"P1"}`）、`GET /client-session`（下发 `client=A` Cookie）、`GET /client/P1.png`（Cookie 守卫）。

## 本地验证方式

```bash
python lab.py dist --port 8000          # 终端 1：启动服务
node verify/accept.mjs http://127.0.0.1:8000   # 终端 2：Chromium 冷开跑 22 项验收
```

依赖 Node 22 与 Playwright（Chromium，本机已预装）。脚本使用三个独立浏览器上下文模拟“当前访客 / 独立访客 / 甲客户”，全部 PASS 时退出码 0，并把实测坐标与 sha256 写入 `verify/results.json`、截图写入 `verify/shots/`。

## 已执行的验证结论（仅记录实际跑过的内容）

- 390×844 视口、P2 说明置于视口中部后撤回 P1：说明距视口顶端坐标 **409.422px → 409.422px**，逐帧采样（约 25 帧，帧数随运行时序浮动，以 `results.json` 为准）最大偏移 **0.00px**、稳定残差 **0px**（要求 ≤12px）；滚动位置 584px → 136px（回卷 448px，恰为 P1 卡片 margin-box）；页面总高度 1843px → 1421px。
- 独立访客会话：公开目录无 P1 原图/标题；旧分享 `?share=P1` 显示撤回且无图无标题、分享 meta 不含 P1；P2 图片（sha256 `1f67de77…`）与分享保持原样；`?share=P3` 不可用。
- 甲客户独立会话：无会话 403，建立会话后交付页可查看 P1，文件 sha256 `24e21390…` 与 `client-delivery/P1.png` 逐字节一致，撤回后仍可访问。
- 对附件原始版本的阴性对照：同视口下 P2 说明跳动 **−448px**（411.25 → −36.75），独立会话旧分享仍泄露 P1 原图与标题。
- 详见 `verify/验收记录.md`。本环境无 Docker 守护进程，镜像构建未在本机执行；容器入口与本地验证使用同一份 `lab.py`、`dist/`、`client-delivery/`。
