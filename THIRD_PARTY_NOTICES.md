## Interface and translation dependencies

[i18next](https://github.com/i18next/i18next) and [Acorn](https://github.com/acornjs/acorn) are MIT licensed. Their license texts are included with the installed packages. The native overlay targets [FlClash v0.9.6](https://github.com/concord-net/FlClash/tree/v0.9.6) under [GPLv3](https://github.com/concord-net/FlClash/blob/v0.9.6/LICENSE). Preserve upstream notices, license terms and corresponding source obligations when distributing a modified build. Official binaries, SDKs and local monitoring data are excluded from this source tree.

# 出口地区数据许可

[IP Geolocation by DB-IP](https://db-ip.com/)

本项目按需从 DB-IP 下载 [IP to City Lite](https://db-ip.com/db/download/ip-to-city-lite) 和 [IP to Country Lite](https://db-ip.com/db/download/ip-to-country-lite) 数据库。两者均由 DB-IP 提供，采用 [Creative Commons Attribution 4.0 International（CC BY 4.0）](https://creativecommons.org/licenses/by/4.0/) 许可。

仓库不包含数据库文件。程序解压并读取原始 MMDB，选取国家或地区代码、一级行政区及城市，优先显示中文名称，并对显示格式进行整理。未改写数据库内容。数据库可能存在误差，DB-IP 不为本项目背书。

如再分发数据库或展示其数据，请保留来源链接、许可说明和必要的修改说明。使用数据的网页应保留指向 [DB-IP](https://db-ip.com/) 的链接。

## 多客户端导出

- 本地二维码使用 [qrcode-generator 1.4.4](https://github.com/kazuhikoarase/qrcode-generator)，Copyright © 2009 Kazuhiko Arase，MIT。通过 npm 安装，Web 提供原包的 qrcode.js，保留其版权与许可注释。再分发请包含 [MIT 许可全文](https://opensource.org/license/mit) 和版权声明。
- 测试依赖 [jsQR 1.4.0](https://github.com/cozmo/jsQR) 与 [playwright-core 1.56.1](https://github.com/microsoft/playwright) 使用 Apache-2.0。按 npm 包内 LICENSE、NOTICE 保留版权、许可和适用的修改说明。项目不打包浏览器或其他客户端。
- 设计参考 [妙妙屋 c60e03b](https://github.com/iluobei/miaomiaowu/tree/c60e03b6f38d00cbadb3b1ebd3a3a4446fe6d1a6)。该提交 README 标注 MIT，根目录未找到独立 LICENSE。未复制其实现、模板、DNS、规则数据或名称正则。仅提供指向固定版本的可选在线入口。其引用的第三方规则集与 ACL4SSR 数据须分别核对上游许可。本项目不分发这些资源。
- sing-box 1.12.14 官方 Windows 构建只用于开发环境校验，未打包。项目自编场景和适配器，依据见[隔离验收记录](docs/multi-client-report.md)。
- 链式实验室在用户选择的本地环境获取上游发布的构建、虚拟机镜像和测试工具。固定来源与摘要见 [lab/assets.json](lab/assets.json)，用途见[实验室](docs/chain-lab.md)。仓库仅包含自编测试代码及下载索引，未打包客户端、第三方实现或系统镜像。使用 Android SDK 组件需遵守 [Android SDK 许可](https://developer.android.com/studio/terms)。OpenWrt、Ubuntu 软件包及各内核、客户端适用各自的许可。请勿将下载缓存、APK、密文和镜像带入再分发包。
