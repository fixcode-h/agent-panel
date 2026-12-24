/** 英文词典的一部分，键是中文原文：挂载时写进 Agent 自己配置里的那几处指向（写不进、被改过、启动检查的提醒，ADR 0113） */
export const EN_MOUNTS_POINTERS: Record<string, string> = {
  '没有这个 Agent：{cli}': 'No such agent: {cli}',
  '写不进 {file}：{error}': 'Cannot write {file}: {error}',
  '{file} 读不通（{detail}），面板不敢往里写：先把它修好再来':
    '{file} cannot be parsed ({detail}), so the panel will not write to it. Fix the file first, then try again',
  '{file} 里的「{key}」不是平常的写法，面板插不进去：先改成平常的写法再来':
    '"{key}" in {file} is written in an unusual form the panel cannot insert into. Rewrite it in the usual form, then try again',
  '{file} 里的「{key}」是行内写法，面板接不上去：先改成 [[{key}]] 再来':
    '"{key}" in {file} is written inline, so the panel cannot add to it. Rewrite it as [[{key}]], then try again',
  '{file} 里已经有一个「{name}」，不是面板写的，面板不覆盖它':
    '{file} already has an entry named "{name}" that the panel did not write; the panel will not overwrite it',
  '{file} 那里已经有别的东西，面板不覆盖它：先挪走或改名再来':
    'Something else is already at {file}; the panel will not overwrite it. Move or rename it, then try again',
  '{file} 一直在被别的程序改，这次没写成：过一会儿再试':
    '{file} keeps being changed by another program, so nothing was written this time. Try again in a moment',
  '你在「挂载到 Agent」里挂载时写几处指向（约定、技能、工具都指到面板目录里的），卸下时全部撤掉，你自己写的内容一个字不动':
    'Mounting under "Mount to agents" writes a few pointers (instructions, skills and tools all point to the panel\'s own folder). Unmounting removes all of them and leaves everything you wrote untouched',
  '不新写：只清面板旧版本部署进去、没改过的整份':
    'Nothing new is written: only removes a whole file that an older panel version deployed and you have not edited',
  '全局说明被另一个文件顶替，约定读不到':
    'Another file takes precedence over the global instructions, so the conventions are not read',
  面板写的内容被改过: 'Something the panel wrote has been edited',
  面板写的内容少了一处: 'One of the places the panel wrote is missing',
  指过去的文件不在了: 'The file it points to no longer exists',
  配置文件读不通: 'A config file cannot be parsed',
  有面板没记过的内容: 'There is panel content the panel has no record of',
  自动保护还没点信任: 'The automatic guards are not trusted yet',
  '挂载到 {name} 的内容要检查': 'Check what is mounted to {name}',
}
