/** 英文词典的一部分，键是中文原文：密钥的加密存放（server/secrets）和它解不开时的提示 */
export const EN_SECRETS: Record<string, string> = {
  '读不了 {file}：{error}。看看它是不是被别的程序占着、当前用户有没有权限读':
    'Cannot read {file}: {error}. Check whether another program is using it and whether the current user may read it',
  '存密钥的文件 {file} 坏了：{error}。面板没有动它：能修就修好，修不好就把它改个名字，再把密钥重新填一遍':
    'The key store {file} is damaged: {error}. The panel has not touched it. Repair it if you can; otherwise rename it and enter your keys again',
  '解密用的文件 {file} 坏了（应该是 32 字节，现在是 {n}），存着的密钥和令牌都解不开。先换回好的那一份；找不回来就把它和 {store} 都改个名字，再把密钥重新填一遍':
    'The decryption file {file} is damaged (expected 32 bytes, found {n}), so the stored keys and tokens cannot be decrypted. Put a good copy back; if there is none, rename both it and {store}, then enter your keys again',
  '解密用的文件 {file} 不见了，存着的密钥和令牌都解不开。先把它放回来；找不回来就把 {store} 改个名字，再把密钥重新填一遍':
    'The decryption file {file} is missing, so the stored keys and tokens cannot be decrypted. Put it back; if you cannot find it, rename {store}, then enter your keys again',
  '密钥存进 {file} 以后读不回来：{error}': 'The key was written to {file} but could not be read back: {error}',
  解出来的和存进去的不一样: 'the decrypted value does not match what was stored',
  '{provider} 的密钥解不开了，请重新填（设置 → 模型）':
    'The key for {provider} can no longer be decrypted. Enter it again (Settings → Model)',
  '{provider} 还没填密钥，请先填上（设置 → 模型）；这家不要密钥的话随便填一个':
    'No key for {provider} yet. Enter one first (Settings → Model); if this provider needs no key, enter anything',
  '{provider} 还没填接口地址，请先填上（设置 → 模型）':
    'No base URL for {provider} yet. Enter it first (Settings → Model)',
  '这家的密钥解不开了，请重新填': 'This provider’s key can no longer be decrypted. Enter it again',
  'API 供应商的密钥：旧版本读不到，要重新填；还原升级前的备份就不用（那份备份里的密钥是原文，别发给别人）':
    'API provider keys: the older version cannot read them, so enter them again. Restoring the pre-upgrade backup avoids this (that backup holds the keys in plain text, so do not share it)',
  '导出的文件里没有密钥和令牌：这台电脑上已经填过的沿用，没有的导入后要在设置里重新填。':
    'Exported files do not contain keys or tokens. Those already saved on this computer are kept; enter the rest again in Settings after importing.',
}
