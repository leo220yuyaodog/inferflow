# InferFlow

面向昇腾推理 PoC 的工作台。用可重复执行的方案管理资源核对、服务部署、流式压测和调优记录。

- [浏览器工作台](https://leo220yuyaodog.github.io/inferflow/) 支持离线规划、配平计算、方案共享和实验复盘。
- [私有执行端](https://github.com/leo220yuyaodog/inferflow/releases) 使用 Go 标准库，内嵌同一套界面。实际执行只在自有环境进行。

仓库只存放通用软件。请勿提交客户数据、访问令牌、实验记录或私有环境配置。

## 先跑一个闭环

打开[昇腾模型库](https://leo220yuyaodog.github.io/inferflow/#models)查看 950DT 候选，或从部署配置进入并按当前硬件筛选。选择会填入 Hugging Face 仓库和固定提交号。候选来自 [vLLM Ascend 支持矩阵](https://docs.vllm.ai/projects/ascend/en/main/user_guide/support_matrix/supported_models.html) 与已映射发布者的交集，仅包含可公开下载 safetensors 的仓库。默认隐藏实验性支持，剔除停维护、仅 API 和受限仓库。家族级支持不保证具体权重、量化方案或 PD 拓扑可直接使用。请核对各仓库许可。

优先展示 [OpenRouter 周榜](https://openrouter.ai/rankings) 前十中发布者和型号均匹配的条目，不合并其他日期或变体的用量。其余按 Hugging Face 近 30 天下载量排序。下载次数不代表推理请求量。每周一北京时间 09:17 触发 Pages 刷新，也可手动运行 Actions。定时任务不写回仓库，离线包和执行端使用构建时快照。更新源码快照可安装 beautifulsoup4 后运行 `python scripts/sync_models.py`。

**多台昇腾服务器**　从实验台右上角进入「多机 SSH」，分别填写 P、D 和代理压测机的内网 IP。请先阅读[控制机与节点接入指南](docs/ssh.md)。公开页面用于规划和导出，远程任务从内网控制机发起。950DT 专用镜像与多机 EP 组网需按现场环境确认。

| 想做的事 | 入口 | 数据放在哪里 |
| --- | --- | --- |
| 不接设备，试一下流程 | [静态版](https://leo220yuyaodog.github.io/inferflow/) → 实验记录 → 查看示例 → 生成复测方案 | 当前浏览器 localStorage |
| 记录已有压测 | 静态版 → 填写服务与负载 → 录入测点，或导入执行端的实验 JSON | 当前浏览器 |
| 跑流式模拟负载 | 运行私有执行端 → 本地演练 → 一键运行 | 进程工作目录的 state.json |
| 测已部署模型 | 设置 FLOW_API → 已有 API → 填写模型 ID → 冒烟 → 启动压测 | 执行端 |
| 从镜像到联测 | 先看[昇腾执行指南](docs/ascend.md)，再到目标节点运行 Linux 版 | 执行端和 Docker 数据卷 |

1. 填写项目、节点、版本、设备编号和方案名。先在“部署配置”选择混部或 PD，检查分配预览，再选择负载。保存方案时以项目和方案名共同区分。
2. 第一次选择“冒烟”。确认服务可用后改为“阶梯并发”，使用“仅压测”复用已部署服务。预热单独计数。变更部署参数前先停止旧服务。取消压测会保留服务与已完成的档位。
3. 进入“实验记录”，查看吞吐、延迟和 SLO。记录现象、适用范围、下一步及采纳状态。点“保存到知识库”后，可按模型、项目、参数或现象搜索并复用。
4. 从“以此为基线”派生下一轮，固定其他变量，只改一个参数，比较两轮原始表格与配置差异。“生成复测方案”只预填建议，不会自动执行。
5. 从“方案库”导出 JSON 给下一位同事。实验 JSON 包含日志和提示词，分享前先脱敏。静态版读入实验后可复盘，私有端导入实验文件只载入配置。基线引用依赖原记录 ID，跨设备比较时应一起导入两轮实验。

## 安装和访问

从 [Releases](https://github.com/leo220yuyaodog/inferflow/releases) 选择对应平台文件，核对 SHA256SUMS。Windows 直接运行 InferFlow.exe。Linux 在独立可写目录执行以下命令，x86 主机将 arm64 改为 amd64。

```sh
chmod +x inferflow-linux-arm64
./inferflow-linux-arm64
```

访问 [本机工作台](http://127.0.0.1:8787/)。不依赖外部数据库或 Node 运行时。需要多人共享时，让各终端通过 SSH 转发或受控 HTTPS 网关访问同一个执行端。例如在客户端运行 `ssh -N -L 8787:127.0.0.1:8787 user@your-host`。反向代理须设置上游 Host 为 127.0.0.1:8787。

| 环境变量 | 用途 |
| --- | --- |
| FLOW_BIND、FLOW_KEY | 默认只监听 127.0.0.1:8787。非回环地址要求至少 16 字节口令。设置后使用 HTTP Basic，用户名任意，密码为口令。需在可信网络外另配 HTTPS |
| FLOW_API、FLOW_TOKEN | 管理员指定的 OpenAI 兼容接口根地址，含 /v1，不含 /chat/completions。令牌可选 |
| FLOW_REGION | 启用华为云 ECS 只读查询，需要节点已安装并配置 hcloud |
| FLOW_ASCEND_IMAGE | 批准运行的 vLLM Ascend 镜像，须与方案完全一致 |
| FLOW_HCCL_IP、FLOW_IFACE、FLOW_PROXY | 昇腾 PD 网卡、该网卡的本机地址和已审核的代理脚本，详见指南 |
| FLOW_ADAPTER | 受信任的多机集群适配器绝对路径。与 FLOW_API 配合使用 |
| FLOW_IMAGE | 可选的 NVIDIA 单机 SGLang 镜像，需支持 sgl-router |
| HF_TOKEN | 可选的 Hugging Face 下载令牌，只在受信任的下载容器使用 |

这是单团队工具。所有登录者都能运行任务与查看历史，不提供租户隔离。一个工作目录和 Docker 宿主机只运行一个执行端，一次执行一个任务。不要直接暴露到公网。状态文件采用临时文件替换，定期备份，长期运行应归档历史。静态站不请求私有 API，清理站点数据或更换浏览器会失去本地记录。敏感项目可下载 static.zip，解压后打开 index.html，使用独立浏览器配置或内网部署。

## 如何读数

- 对 OpenAI 流式 Chat Completions 发请求，预热后各档依次执行。目标速率为 0 时按并发上限持续补请求，否则等间隔调度并受并发上限约束。每档请求数是总量。默认单请求超时五分钟。
- TTFT 取首次非空正文或 reasoning_content。E2E 到 [DONE]，TPOT 按每条输出至少两个 token 的请求计算 (E2E − TTFT) / (输出长度 − 1)，包含末尾协议开销。分位数取最近秩。成功请求数或成功 token 总量除以整档墙钟时长得到吞吐。
- 依赖 stream_options.include_usage。缺少用量时相应指标留空。缓存占比按 cached_tokens 总和除以 prompt_tokens 总和。变化前缀是可重复的请求序号，跨轮可能复用缓存。固定输出发送 ignore_eos 并核对实际长度。相同文本和变化前缀应分别测量。
- TTFT 与 TPOT 的 P50 都严格小于各自启用的阈值，且没有失败请求，才判为达标。短输出和长输出仅作负载探测。纯 P、纯 D 容量须通过独立测量获得。配平估算不代替整组验证。

## 维护与验证

使用 Go 1.22+ 和 Node 20+。在 Windows 若本地 Go 默认交叉编译，先设置 `$env:GOOS='windows'`。可运行 `go test ./...`、`go vet ./...`、`node --test tests/core.test.cjs`、`go build .`。前端改动需重新编译以更新嵌入资源。

[Actions](https://github.com/leo220yuyaodog/inferflow/actions) 对 PR 和 main 运行 Go 竞态检测、前端测试、Chrome 启动检查、三平台编译。main 验证通过后仅发布 site 目录。推送 v 开头的版本标签后构建 GitHub Release 和校验清单。CI 使用模拟服务和构造数据，未覆盖真实云租户、NPU 通信和设备性能。
