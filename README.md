# 红果（hongguo）站源模块

小恐龙短剧 / 短剧 App 的 JS 站源模块，提供红果短剧、漫剧、AI 剧与听书/小说的目录、详情与取流。

- 模块 ID：`hongguo`
- 当前版本：`1.3.0`
- 运行时：`js`（api 1）
- 实现来源：按 Go 版 `provider_hongguo*.go` 逐函数移植，不依赖 Node/global，仅使用宿主 `host` API

## 能力

`search` · `suggestions` · `recommendations` · `danmaku` · `devices` · `rankings` · `seasons` · `cover` · `metadata` · `catalogState`

分类除短剧（真人/AI/漫剧）外，含「听书」「小说」两个书城分类；听书章节以 `hongguo-audio://<item_id>` 标识，取流走 `/reading/reader/audio/playinfo/`。

## 允许访问的域名

```
hongguoduanju.com
www.hongguoduanju.com
api5-normal-sinfonlineb.fqnovel.com
api5-normal-sinfonlinea.fqnovel.com
log.snssdk.com
vas-lf-x.snssdk.com
```

## 安装

- 在线仓库：模块页「在线仓库」中安装（索引 `sfytj/index`）
- 手动：模块页「手动 → 从地址安装」，填入本仓库对应 tag 的 zip 链接

## 版本

| 版本 | 说明 |
|---|---|
| 1.3.0 | 接入听书/小说：分类、搜索合并、详情 `book-` 前缀、`hongguo-audio://` 取流；CENC 密钥以 base64 原样交付 |
| 1.1.0 | 取流接口适配新版 |
| 1.0.0 | 首个版本 |
