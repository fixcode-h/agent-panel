/**
 * 生成 ed25519 密钥对，返回前先确认读得回来。
 * ssh2（1.17）写密钥时会把公钥开头的 0 去掉，大约三百把里有一把连它自己都读不了：
 * 装成面板密钥以后每次登录都报 Cannot parse privateKey，而这时密码已经清掉了。碰上就换一把
 */
export async function newKeyPair(comment = '') {
  const { default: ssh2 } = await import('ssh2')
  for (;;) {
    const pair = ssh2.utils.generateKeyPairSync('ed25519', { comment })
    if (await readableKey(pair.private)) return pair
  }
}

/** 这把私钥 ssh2 读不读得了：读不了的拿去登录，连带着给的密码也不试就直接报错 */
export async function readableKey(key: string) {
  const { default: ssh2 } = await import('ssh2')
  return !(ssh2.utils.parseKey(key) instanceof Error)
}
