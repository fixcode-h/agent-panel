/** 检测时访问的地址；环境变量给测试用：没有外网的机器上换成本机的假网站（scripts/app-proxy/lab.mjs） */
import { TEST_URL as GENERATE_204 } from '../../../shared/tools/app-proxy/kernel-config.ts'

export const TEST_URL = process.env.AGENT_PANEL_APP_PROXY_TEST_URL || GENERATE_204
/** 回 { ip, country, city } */
export const IP_URL = process.env.AGENT_PANEL_APP_PROXY_IP_URL || 'https://ipinfo.io/json'
