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

## 常见问题

- **镜像延迟**：gh-proxy/ghfast 通常实时；jsDelivr 对分支有缓存，可能晚一些。App 依次尝试，不会只看 jsDelivr。
- **App 里显示「没有新版本」**：确认 `latest.json` 的版本比 App 已安装的版本大；同名版本不会重复更新。
- 版本只升不降：回滚请发一个版本号更大的旧代码包，例如把 `1.1.2` 的代码以 `1.1.3` 发布。
