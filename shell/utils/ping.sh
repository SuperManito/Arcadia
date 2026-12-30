#!/bin/bash

## 存量镜像未预装 iputils-ping 时的兜底：apt 放后台跑，避免脚本被探测超时终止时把 dpkg 打断在半程；锁目录保证并发探测只触发一次
function ensure_ping() {
    command -v ping >/dev/null 2>&1 && return 0
    mkdir /tmp/arcadia-ping-install.lock 2>/dev/null || return 0
    (
        apt-get update -qq
        apt-get install -y --no-install-recommends iputils-ping
        rmdir /tmp/arcadia-ping-install.lock
    ) >/dev/null 2>&1 &
}

## Ping 探测 - 调用系统 ping 发送固定数量 ICMP 包，输出单行 JSON 给后端，避免后端解析本地化输出
function run_ping() {
    local host="$1"
    local count="${2:-4}"

    ## 以 - 开头的目标会被 ping 当作命令行选项解析，直接拒绝
    if [[ -z "${host}" || "${host}" == -* ]]; then
        echo '{"ok": 0, "avg": 0, "loss": 100, "error": "目标地址无效"}'
        return
    fi
    if ! command -v ping >/dev/null 2>&1; then
        ensure_ping
        echo '{"ok": 0, "avg": 0, "loss": 100, "error": "系统缺少 ping 命令（已后台触发安装，稍后重试）"}'
        return
    fi

    ## LANG=C 固定输出语言，解析依赖英文关键字；timeout 兜底 DNS 卡住等失控场景（-c4 -i0.5 -W2 正常最迟 ~3.5s 返回）
    local output
    output="$(LANG=C LC_ALL=C timeout 8 ping -n -c "${count}" -i 0.5 -W 2 "${host}" 2>&1)"
    local code=$?

    if [[ ${code} -eq 124 ]]; then
        echo '{"ok": 0, "avg": 0, "loss": 100, "error": "ICMP 探测超时"}'
        return
    fi
    if echo "${output}" | grep -Eq "Name or service not known|bad address|cannot resolve|Unknown host"; then
        echo '{"ok": 0, "avg": 0, "loss": 100, "error": "域名解析失败"}'
        return
    fi
    if echo "${output}" | grep -q "Operation not permitted"; then
        echo '{"ok": 0, "avg": 0, "loss": 100, "error": "无 ICMP 发送权限（容器未放行）"}'
        return
    fi

    ## 任一回应即判成功（丢包容错），耗时取平均 RTT；与 uptime-kuma 的判定语义一致
    local loss
    loss="$(echo "${output}" | sed -n 's|.*[ ,]\([0-9]\{1,3\}\)% packet loss.*|\1|p')"
    local avg
    avg="$(echo "${output}" | sed -n 's|.*= *\([0-9.]*\)/\([0-9.]*\)/[0-9.]*.*|\2|p')"

    if [[ -z "${avg}" ]]; then
        if [[ "${loss}" == "100" ]]; then
            echo "{\"ok\": 0, \"avg\": 0, \"loss\": 100, \"error\": \"ICMP 无响应（丢包 ${count}/${count}）\"}"
        else
            echo "{\"ok\": 0, \"avg\": 0, \"loss\": ${loss:-100}, \"error\": \"ICMP 探测失败\"}"
        fi
        return
    fi
    echo "{\"ok\": 1, \"avg\": ${avg}, \"loss\": ${loss:-0}, \"error\": \"\"}"
}

run_ping "$@"
