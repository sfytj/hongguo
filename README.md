# 红果站源热更新仓库

这个仓库只存放「小恐龙短剧」红果站源的**已签名更新包**，App 启动时会自动来取新版本，不需要重新打包 App。

## 目录

```
src/                              站源源码（在 GitHub 上改这里）
  manifest.json                   模块清单，version 必须随每次修改调大
  main.js                         站源逻辑
tools/sign_source.py              CI 签名脚本
v1/modules/hongguo/latest.json    App 读取的更新清单
v1/modules/hongguo/hongguo-*.zip  已签名的更新包
```

## App 怎么取更新

App 会依次尝试这些地址（内置在 App 的 native core 里）：

```
https://ghfast.top/https://raw.githubusercontent.com/sfytj/hongguo/main/v1/modules/hongguo/latest.json
https://gh-proxy.com/https://raw.githubusercontent.com/sfytj/hongguo/main/v1/modules/hongguo/latest.json
https://raw.githubusercontent.com/sfytj/hongguo/main/v1/modules/hongguo/latest.json
https://cdn.jsdelivr.net/gh/sfytj/hongguo@main/v1/modules/hongguo/latest.json
```

拿到 `latest.json` 后下载 zip，校验 SHA-256 与 Ed25519 签名，确认包内 `id=hongguo`、版本号与清单一致，并且比本机新，才会替换；失败就继续用 App 内置的版本。

- 国内优先走 ghfast / gh-proxy 镜像，官方 raw 与 jsDelivr 兜底。
- 签名公钥（`dIhPBvgY/DiquuOM6i98368C9OHb8/7R/hncXNw+OWU=`）已经写死在 App 里，换公钥需要重新打包 App。
- 公钥 SHA-256 指纹：`fa47b228f133412ad7a23ebce487afca9d48e7c28c3228ea63425adca0edc0e7`。

## 更新方式 A：只改 `src/main.js`（推荐）

> **你只需要改 `src/main.js`。** 版本号会自动在当前已发布版本上 +1，zip 和 `latest.json` 由 Action 生成；不要手改 `v1/latest.json`，里面的 SHA-256 和签名对不上会被 App 拒绝。
>
> 仓库里已经发布 **1.1.1**，没有配置 Secret 也能被 App 直接拉取。配置 Secret 后，Action 才会自动签名并发布新版本；没配置时 Action 会跳过，不会报错。

1. 在 GitHub 网页里编辑 `src/main.js` 并提交。
2. `publish-source` Action 自动打包、签名，把新版本写进 `v1/modules/hongguo/` 并提交回仓库。
3. App 下次启动自动更新。

想指定版本号（例如 2.0.0）时，把 `src/manifest.json` 的 `version` 调大即可；Action 会优先用你写的版本，否则自动 +1。

第一次使用前，需要在仓库 **Settings → Secrets and variables → Actions → New repository secret** 添加：

- Name: `SOURCE_SIGNING_KEY`
- Secret: `C:\Users\Administrator\.guoapp-source-signing.json` 里的 `privateKey` 字段（base64 私钥）

> 私钥只放 Secret，不要提交到仓库。丢失私钥后就无法再签新包，只能重新打包 App 换公钥；请离线备份这个 JSON 文件。

Action 需要写仓库权限：**Settings → Actions → General → Workflow permissions** 选择 `Read and write permissions`。仓库必须是 **Public**，否则 raw 链接需要 token，App 不会带 token。

## 更新方式 B：本地签名后上传

在 App 项目里：

```bat
python scripts\publish_source.py --version 1.1.2
```

然后把 `dist/v1` 整个目录上传到本仓库根目录（覆盖 `latest.json`，新增 zip）。适合不想把私钥放进 GitHub Secrets 的情况。

## 常见问题

- **raw 404**：仓库还没有 `main` 分支或文件没推上去；第一次发布后才会出现。
- **Action 没有提交**：检查 Secret 名称、Workflow permissions 是否为 Read and write。
- **镜像延迟**：gh-proxy/ghfast 通常实时；jsDelivr 对分支有缓存，可能晚一些。App 依次尝试，不会只看 jsDelivr。
- **App 里显示「没有新版本」**：确认 `latest.json` 的版本比 App 已安装的版本大；同名版本不会重复更新。
- 版本只升不降：回滚请发一个版本号更大的旧代码包，例如把 `1.1.2` 的代码以 `1.1.3` 发布。
