/** 数据版本和升级前的备份：退回旧版本、页面顶部「数据比程序新」的提示、把换下来的数据换回来 */
export const EN_DATA_VERSION: Record<string, string> = {
  // 页面顶部的提示
  这份数据是更新版本的面板写的: 'This data was written by a newer version of the panel',
  '：现在的版本读不全，有些对话和设置可能看不到。更新回 v{version} 或更新的版本就都在。':
    ': this version can’t read all of it, so some conversations and settings may be missing. Update to v{version} or later to see everything.',
  '：现在的版本读不全，有些对话和设置可能看不到。更新回新版本就都在。':
    ': this version can’t read all of it, so some conversations and settings may be missing. Update to a newer version to see everything.',
  去更新: 'Update',
  '还原备份…': 'Restore backup…',
  看看缺什么: 'See what’s missing',
  现在的版本读不全这份数据: 'This version can’t read all of this data',
  '还原升级前的备份？': 'Restore the backup from before the upgrade?',
  '现在这个版本看不到、或者要重来的：': "What this version can't show, or that has to be redone:",
  '还原后，设置、项目和对话回到 {time} 数据升级之前的样子，那之后的新对话和改动就看不到了。现在这份会先另存，以后更新回新版，在「设置 → 数据」里能换回来。附件、对话的工作目录和插件数据不动。':
    'Settings, projects and conversations go back to how they were before the data upgrade at {time}. Anything created or changed after that will no longer be visible. The current data is saved first, and you can switch back to it under Settings → Data after updating again. Attachments, conversation working folders and plugin data are not touched.',
  还原备份: 'Restore backup',
  '已经还原，正在刷新': 'Restored. Reloading…',
  // 换成旧版本前的确认框
  '认不出 v{version} 能读哪一版数据（早期的包里没写），不确定换过去能不能看到全部对话和设置。建议先到「设置 → 数据」导出一份备份。':
    'Can’t tell which data version v{version} reads (early packages don’t say), so it may not show all conversations and settings. Export a backup under Settings → Data first.',
  '数据已经升级到第 {current} 版，v{version} 只认得到第 {reads} 版。换过去以后：':
    'Your data is at version {current}, but v{version} only reads up to version {reads}. After switching:',
  数据怎么办: 'What to do with the data',
  只换程序: 'Program only',
  连数据一起回到升级前: 'Program and data',
  '设置、项目和对话回到 {time} 数据升级之前的样子，那之后的新对话和改动就看不到了。现在这份会先另存，以后更新回新版，在「设置 → 数据」里能换回来。附件、对话的工作目录和插件数据不动。':
    'Settings, projects and conversations go back to how they were before the data upgrade at {time}. Anything created or changed after that will no longer be visible. The current data is saved first, and you can switch back to it under Settings → Data after updating again. Attachments, conversation working folders and plugin data are not touched.',
  '数据留在现在的样子，上面这些看不到或者要重来；以后更新回新版还在。':
    'The data stays as it is now. The items above are missing or have to be redone, and come back when you update again.',
  '升级数据之前（{time}）留了一份备份，可以连数据一起换回去。先选一种再继续。':
    'A backup was kept before the data upgrade ({time}), so the data can go back too. Choose one to continue.',
  '会换回更新前的程序文件，然后自动重启。之后还可以再换回当前版本。':
    'Restores the program files from before the update and restarts. You can switch back to the current version later.',
  '会用这个包替换当前程序，然后自动重启。有任务在执行、后台任务在跑时，会等它们结束后再替换。':
    'Replaces the current program with this package and restarts. If tasks or background jobs are running, it waits for them to finish first.',
  '会下载这个较旧的包，先核对它读不读得全现在的数据：读得全就替换当前程序并自动重启；读不全会先停下来，写明会看不到什么，由你决定。':
    'Downloads this older package and checks whether it can read all of your data. If it can, the current program is replaced and restarted. If not, it stops, lists what would be missing and lets you decide.',
  // 设置 →「数据」：换下来的数据、升级前的备份
  导入数据之前的: 'Before importing',
  退回旧版本之前的: 'Before going back to an older version',
  还原升级前备份之前的: 'Before restoring an upgrade backup',
  换回旧数据之前的: 'Before switching to older data',
  '导入数据、退回旧版本、还原备份时换下来的数据留在这里，只留最近 3 份。「换回这份」会整份换回来，现在的这份再留下；不需要了可以直接删掉目录。':
    'Data replaced by an import, a rollback or a restore is kept here (latest 3). “Switch back” puts the whole copy back and keeps the current one here instead. Delete a folder when you no longer need it.',
  '这次没做完，原来的数据还没换回来，重启面板会再试一次：{error}':
    'This one didn’t finish and the original data isn’t back yet. Restarting the panel tries again: {error}',
  换回这份: 'Switch back',
  '换回这份数据？': 'Switch back to this data?',
  '{kinds}会整份换成 {time} 换下来的那份，那之后的新对话和改动就看不到了。现在的这份会留在数据目录的 backup 里，还能再换回来。换好后页面会刷新。':
    '{kinds} will be replaced by the copy set aside at {time}. Anything created or changed after that will no longer be visible. The current data stays in the backup folder of the data directory, so you can switch back again. The page reloads when done.',
  换回: 'Switch back',
  '已经换回来，正在刷新': 'Switched back. Reloading…',
  '面板更新时数据格式有变化的，升级前会自动留一份备份，退回旧版本时可以用它把数据一起换回去。现在有 {n} 份，占 {size}，在 {dir}。':
    'When an update changes the data format, a backup is kept automatically so the data can go back with an older version. Currently {n} kept, using {size}, in {dir}.',
  '上次还原数据没做完面板就退出了，已经换回原来的数据。需要的话再还原一次':
    'The panel quit before the last data restore finished, so the original data was put back. Restore again if you still need to.',
  '上次还原数据没做完，原来的数据还没换回来，都在 {dir}。重启面板会再试一次：{error}':
    'The last data restore didn’t finish and the original data isn’t back yet. It is all in {dir}. Restarting the panel tries again: {error}',
  // 服务端
  '没有还原，现有的数据没有变：{error}': 'Not restored. Your current data is unchanged: {error}',
  '还原失败，已经换回原来的数据：{error}': 'Restore failed and the original data was put back: {error}',
  '升级前的备份已经不在了（只留最近 {n} 份），数据只能留在现在的样子':
    'The backup from before the upgrade is gone (only the latest {n} are kept), so the data has to stay as it is now.',
  '升级到现在这版数据时，面板还不会留整份备份，没有能还原的，数据只能留在现在的样子':
    'The data was upgraded before the panel started keeping full backups, so there is nothing to restore and the data has to stay as it is now.',
  '认不出这个版本能读哪一版数据，没法挑对应的备份':
    'Can’t tell which data version that release reads, so no matching backup can be picked.',
  '这份备份已经不在了，没有还原，现有的数据没有变':
    'This backup no longer exists. Nothing was restored and your data is unchanged.',
  '这份备份的数据版本这个面板用不了，没有还原，现有的数据没有变':
    'This panel can’t use a backup of that data version. Nothing was restored and your data is unchanged.',
  '这份数据已经不在了，没有还原，现有的数据没有变':
    'This copy no longer exists. Nothing was restored and your data is unchanged.',
  '这份数据没有记版本，或者太旧，不能直接换回来。先退出面板，再把里面的内容拷回数据目录':
    'This copy has no data version or is too old to switch back directly. Quit the panel, then copy its contents back into the data folder.',
  '这份数据是更新版本的面板写的（第 {version} 版，这个面板认得到第 {program} 版）：先把面板更新回去，再换回来':
    'This copy was written by a newer panel (data version {version}, this one reads up to {program}). Update the panel first, then switch back.',
  没说要还原哪一份备份: 'No backup specified to restore',
  没说要换回哪一份数据: 'No data copy specified to switch back to',
  'v{version} 读不全现在的数据：先在确认框里选只换程序，还是连数据一起回到升级前':
    'v{version} can’t read all of your data. In the confirmation dialog, first choose whether to switch only the program or take the data back too.',
  还原数据: 'Restoring data',
  '。数据也没能换回来：{error}，重启面板会再试一次':
    '. The data couldn’t be switched back either: {error}. Restarting the panel tries again.',
  // 每次数据升级之后，旧版本会看不到什么
  '工作流里「待你决定」的提问：旧版本只当普通消息显示，不能在卡片上回答':
    '“Your decision needed” questions in workflows: the older version shows them as plain messages you can’t answer on the card',
  '项目的 cherry-pick 目标：旧版本当成没设': 'Project cherry-pick targets: treated as not set',
  '子对话之间的先后等待：旧版本不认，排队的子对话不会自己开始':
    'Ordering between child conversations: not recognized, so queued child conversations won’t start on their own',
  '「每个对话都带」的技能：旧版本不带，要重新勾':
    'Skills set to “Include in every conversation”: not included, so you have to select them again',
  '生图设置和原画还原的门槛：旧版本按默认值':
    'Image generation settings and design restore thresholds: defaults are used',
  '用角色的对话里中途换过的模型：旧版本可能换回角色原来的模型':
    'Models changed midway in agent conversations: may switch back to the agent’s original model',
  '「命令在哪跑」学到的记录和你固定的选择：旧版本从头学':
    'Learned records and your pinned choices for where commands run: learning starts over',
  '远程桌面（frp）打开面板时自动连接：保持关着，旧版本里要用就再打开':
    'Remote desktop (frp) auto-connect when the panel opens: stays off, turn it on again in the older version if you need it',
  '改成按项目生效的技能：旧版本在原来的位置找不到，用不了':
    'Skills switched to per-project: can’t be found in their old location, so they are unavailable',
  '对话里点过的「一直允许」和推送授权：旧版本看不到，会重新问你':
    '“Always allow” choices and push permissions in conversations: not visible, so you’ll be asked again',
  '你结束过工作流运行、计划停下来等你决定的那一步：旧版本里会一直写着在等你，让 Agent 更新一下计划':
    'Plan steps waiting for your decision after you ended a workflow run: they keep showing as waiting for you; ask the agent to update the plan',
  '合并掉的技能上你设过的「每个对话都带」、推送条件和不列进索引：旧版本里按默认，要重新设':
    'Your “Include in every conversation”, push condition and index settings for merged skills: defaults are used, so you have to set them again',
  'GameTest 验证那个技能上你设过的「每个对话都带」和推送条件：旧版本里按默认，要重新设':
    'Your “Include in every conversation” and push condition settings for the GameTest verification skill: defaults are used, so you have to set them again',
}
