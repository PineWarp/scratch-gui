/**
 * 汉字 → 拼音。移植自 Gandi 3 search/pinyin.ts（那份依赖 tiny-pinyin）：
 * 这里把常用字表内联进来，避免给这个仓库加新依赖。覆盖常用字 + 积木栏里出现过的
 * 字；没收录的字退回原文（小写），拼音匹配不上，别的照旧 —— 和 tiny-pinyin 不可用
 * 时的降级路径一致。
 *
 * 多音字按词钉死（重复、角色、执行……），和 Gandi 3 的 WORDS 一致。
 * 表按「字 拼音」空格分隔，解析一次，重复字以第一次为准。
 */

const RAW = `
爱 ai 安 an 桉 an 岸 an 按 an 暗 an 案 an 肮 ang 昂 ang 盎 ang 凹 ao 熬 ao 傲 ao 袄 ao 八 ba 巴 ba 疤 ba 笆 ba 拔 ba 靶 ba 把 ba 爸 ba 罢 ba 霸 ba 坝 ba 灞 ba 白 bai 百 bai 柏 bai 摆 bai 败 bai 拜 bai 稗 bai 班 ban 般 ban 颁 ban 斑 ban 搬 ban 阪 ban 板 ban 版 ban 半 ban 伴 ban 办 ban 扮 ban 绊 ban 邦 bang 帮 bang 梆 bang 榜 bang 膀 bang 绑 bang 棒 bang 磅 bang 蚌 bang 傍 bang 谤 bang 包 bao 苞 bao 胞 bao 剥 bao 薄 bao 雹 bao 保 bao 堡 bao 饱 bao 宝 bao 抱 bao 报 bao 暴 bao 爆 bao 豹 bao 鲍 bao 杯 bei 背 bei 悲 bei 碑 bei 北 bei 贝 bei 备 bei 惫 bei 焙 bei 被 bei 辈 bei 奔 ben 本 ben 苯 ben 笨 ben 崩 beng 绷 beng 逼 bi 鼻 bi 笔 bi 必 bi 毕 bi 闭 bi 壁 bi 避 bi 臂 bi 碧 bi 敝 bi 币 bi 边 bian 鞭 bian 编 bian 贬 bian 扁 bian 便 bian 变 bian 遍 bian 辩 bian 辫 bian 标 biao 彪 biao 膘 biao 表 biao 憋 biao 别 bie 瘪 bie 宾 bin 滨 bin 缤 bin 殡 bin 禀 bin 冰 bing 兵 bing 丙 bing 饼 bing 并 bing 病 bing 拨 bo 波 bo 播 bo 博 bo 搏 bo 膊 bo 伯 bo 驳 bo 帛 bo 泊 bo 捕 bu 不 bu 布 bu 步 bu 部 bu 怖 bu 猜 cai 裁 cai 才 cai 财 cai 材 cai 踩 cai 采 cai 彩 cai 菜 cai 蔡 cai 参 can 惨 can 渗 can 骖 can 餐 can 残 can 蚕 can 惭 can 灿 can 仓 cang 沧 cang 苍 cang 藏 cang 操 cao 糙 cao 草 cao 曹 cao 槽 cao 嘈 cao 册 ce 侧 ce 测 ce 策 ce 层 ceng 插 cha 茶 cha 察 cha 差 cha 叉 cha 杈 cha 侪 chai 柴 chai 豺 chai 馋 chai 缠 chan 禅 chan 蝉 chan 馋 chan 铲 chan 产 chan 阐 chan 颤 chan 昌 chang 长 chang 肠 chang 尝 chang 偿 chang 场 chang 厂 chang 畅 chang 唱 chang 倡 chang 钞 chao 抄 chao 超 chao 朝 chao 潮 chao 吵 chao 炒 chao 车 che 扯 che 彻 che 撤 che 尘 chen 陈 chen 沉 chen 晨 chen 趁 chen 称 chen 撑 cheng 成 cheng 呈 cheng 承 cheng 城 cheng 诚 cheng 乘 cheng 程 cheng 惩 cheng 澄 cheng 橙 cheng 吃 chi 痴 chi 迟 chi 持 chi 匙 chi 尺 chi 齿 chi 耻 chi 侈 chi 斥 chi 赤 chi 翅 chi 冲 chong 充 chong 虫 chong 崇 chong 宠 chong 抽 chou 仇 chou 筹 chou 绸 chou 酬 chou 丑 chou 瞅 chou 臭 chou 出 chu 初 chu 除 chu 厨 chu 锄 chu 雏 chu 础 chu 储 chu 处 chu 触 chu 畜 chu 搐 chuo 揣 chuai 川 chuan 穿 chuan 传 chuan 船 chuan 椽 chuan 喘 chuan 串 chuan 疮 chuang 窗 chuang 床 chuang 创 chuang 吹 chui 炊 chui 锤 chui 垂 chui 春 chun 纯 chun 唇 chun 醇 chun 蠢 chun 词 ci 瓷 ci 慈 ci 磁 ci 雌 ci 辞 ci 次 ci 刺 ci 赐 ci 聪 cong 从 cong 丛 cong 凑 cou 粗 cu 醋 cu 促 cu 催 cui 脆 cui 璀 cui 粹 cui 村 cun 存 cun 达 da 答 da 打 da 大 da 呆 dai 代 dai 带 dai 待 dai 袋 dai 逮 dai 戴 dai 贷 dai 担 dan 丹 dan 单 dan 胆 dan 旦 dan 诞 dan 但 dan 弹 dan 蛋 dan 淡 dan 氮 dan 当 dang 铛 dang 档 dang 荡 dang 刀 dao 导 dao 岛 dao 倒 dao 到 dao 道 dao 盗 dao 稻 dao 悼 dao 德 de 的 de 得 de 灯 deng 登 deng 瞪 deng 凳 deng 邓 deng 堤 di 低 di 滴 di 迪 di 笛 di 敌 di 底 di 抵 di 地 di 第 di 帝 di 递 di 弟 di 缔 di 蒂 di 点 di 典 dian 电 dian 垫 dian 殿 dian 奠 dian 淀 dian 雕 diao 凋 diao 刁 diao 叼 diao 调 diao 钓 diao 掉 diao 吊 diao 钉 ding 丁 ding 顶 ding 订 ding 定 ding 锭 ding 丢 diu 东 dong 冬 dong 懂 dong 动 dong 洞 dong 栋 dong 咚 dong 董 dong 豆 dou 斗 dou 抖 dou 陡 dou 蚪 dou 毒 dou 读 du 独 du 度 du 渡 du 镀 du 杜 du 肚 du 赌 du 堵 du 妒 du 短 duan 锻 duan 段 duan 断 duan 缎 duan 堆 dui 兑 dui 对 dui 队 dui 吨 dun 墩 dun 蹲 dun 顿 dun 多 duo 夺 duo 朵 duo 躲 duo 舵 duo 惰 duo 鹅 e 俄 e 蛾 e 恶 e 饿 e 恩 en 儿 er 而 er 耳 er 二 er 尔 er 饵 er 发 fa 乏 fa 法 fa 伐 fa 罚 fa 阀 fa 筏 fa 佛 fo 拂 fo 否 fou 缶 fou 咖 ga 嘎 ga 该 gai 改 gai 盖 gai 钙 gai 溉 gai 概 gai 干 gan 甘 gan 杆 gan 肝 gan 竿 gan 柑 gan 赶 gan 感 gan 敢 gan 赣 gang 冈 gang 刚 gang 纲 gang 钢 gang 岗 gang 港 gang 杠 gang 高 gao 糕 gao 膏 gao 羔 gao 搞 gao 告 gao 割 ge 鸽 ge 歌 ge 阁 ge 搁 ge 革 ge 格 ge 葛 ge 隔 ge 骼 ge 个 ge 各 ge 给 gei 根 gen 跟 gen 更 geng 耕 geng 羹 geng 工 gong 弓 gong 公 gong 功 gong 攻 gong 宫 gong 恭 gong 供 gong 躬 gong 巩 gong 汞 gong 拱 gong 共 gong 贡 gong 勾 gou 沟 gou 钩 gou 够 gou 狗 gou 构 gou 购 gou 苟 gou 垢 gou 姑 gu 孤 gu 辜 gu 估 gu 骨 gu 谷 gu 鼓 gu 股 gu 古 gu 故 gu 固 gu 顾 gu 雇 gu 瓜 gua 刮 gua 括 gua 挂 gua 乖 guai 拐 guai 怪 guai 关 guan 观 guan 官 guan 冠 guan 棺 guan 管 guan 馆 guan 惯 guan 灌 guan 罐 guan 光 guang 逛 guang 归 gui 规 gui 硅 gui 轨 gui 鬼 gui 桂 gui 柜 gui 贵 gui 跪 gui 滚 gun 棍 gun 锅 guo 郭 guo 国 guo 果 guo 裹 guo 过 guo 活 huo 或 huo 货 huo 获 huo 祸 huo 惑 huo 霍 huo 豁 huo 击 ji 机 ji 鸡 ji 积 ji 基 ji 激 ji 讥 ji 畸 ji 及 ji 吉 ji 级 ji 极 ji 即 ji 急 ji 疾 ji 棘 ji 集 ji 籍 ji 辑 ji 几 ji 己 ji 挤 ji 脊 ji 计 ji 记 ji 纪 ji 技 ji 忌 ji 季 ji 既 ji 济 ji 寂 ji 继 ji 祭 ji 迹 ji 嘉 jia 家 jia 加 jia 佳 jia 夹 jia 颊 jia 甲 jia 假 jia 价 jia 架 jia 驾 jia 嫁 jia 尖 jian 坚 jian 监 jian 兼 jian 煎 jian 拣 jian 俭 jian 茧 jian 检 jian 减 jian 剪 jian 简 jian 见 jian 件 jian 建 jian 剑 jian 荐 jian 贱 jian 健 jian 渐 jian 鉴 jian 键 jian 箭 jian 姜 jiang 江 jiang 僵 jiang 疆 jiang 讲 jiang 奖 jiang 桨 jiang 匠 jiang 将 jiang 降 jiang 酱 jiang 交 jiao 郊 jiao 浇 jiao 骄 jiao 娇 jiao 胶 jiao 椒 jiao 焦 jiao 蕉 jiao 角 jiao 脚 jiao 搅 jiao 缴 jiao 饺 jiao 绞 jiao 狡 jiao 教 jiao 叫 jiao 轿 jiao 较 jiao 阶 jie 皆 jie 结 jie 接 jie 揭 jie 街 jie 节 jie 劫 jie 杰 jie 洁 jie 截 jie 竭 jie 捷 jie 睫 jie 戒 jie 借 jie 介 jie 届 jie 界 jie 巾 jin 斤 jin 金 jin 津 jin 筋 jin 仅 jin 紧 jin 谨 jin 锦 jin 尽 jin 进 jin 近 jin 劲 jin 晋 jin 浸 jin 禁 jin 京 jing 经 jing 茎 jing 惊 jing 晶 jing 睛 jing 精 jing 井 jing 颈 jing 景 jing 警 jing 净 jing 竞 jing 竟 jing 敬 jing 境 jing 镜 jing 径 jing 揪 jiu 究 jiu 九 jiu 鸠 jiu 久 jiu 玖 jiu 酒 jiu 旧 jiu 救 jiu 就 jiu 舅 jiu 驹 ju 拘 ju 菊 ju 局 ju 桔 ju 橘 ju 咀 ju 矩 ju 举 ju 沮 ju 句 ju 巨 ju 拒 ju 具 ju 距 ju 剧 ju 惧 ju 据 ju 锯 ju 俱 ju 飓 ju 嚼 ju 局 ju 决 jue 诀 jue 绝 jue 崛 jue 掘 jue 爵 jue 捐 juan 圈 juan 卷 juan 倦 juan 绢 juan 眷 juan 娟 juan 军 jun 均 jun 菌 jun 君 jun 龟 jun 钧 jun 俊 jun 郡 jun 峻 jun 骏 jun 竣 jun 卡 ka 开 kai 揩 kai 楷 kai 慨 kai 凯 kai 刊 kan 勘 kan 坎 kan 砍 kan 看 kan 瞰 kan 康 kang 慷 kang 糠 kang 扛 kang 抗 kang 炕 kang 考 kao 烤 kao 拷 kao 靠 kao 犒 kao 苛 ke 科 ke 颗 ke 柯 ke 磕 ke 壳 ke 咳 ke 可 ke 渴 ke 克 ke 刻 ke 客 ke 课 ke 肯 ke 啃 ke 垦 ken 恳 ken 坑 keng 空 kong 控 kong 孔 kong 恐 kong 抠 kou 口 kou 扣 kou 寇 kou 枯 ku 哭 ku 窟 ku 库 ku 酷 ku 裤 ku 夸 kua 垮 kua 跨 kua 挎 kua 块 kuai 快 kuai 筷 kuai 宽 kuan 款 kuan 匡 kuang 筐 kuang 狂 kuang 诳 kuang 框 kuang 眶 kuang 亏 kui 盔 kui 窥 kui 葵 kui 魁 kui 睽 kui 愧 kui 昆 kun 捆 kun 困 kun 扩 kuo 阔 kuo 括 kuo 拉 la 啦 la 辣 la 蜡 la 腊 la 蓝 lan 篮 lan 拦 lan 栏 lan 婪 lan 澜 lan 兰 lan 岚 lan 揽 lan 缆 lan 榄 lan 懒 lan 烂 lan 滥 lan 郎 lang 廊 lang 狼 lang 琅 lang 螂 lang 榔 lang 脑 nao 恼 nao 内 nei 那 na 哪 na 娜 na 纳 na 捺 na 奶 nai 乃 nai 耐 nai 奈 nai 男 nan 南 nan 难 nan 楠 nan 喃 nan 赧 nan 囊 nang 挠 nao 呢 ne 讷 ne 嫩 nen 喷 pen 盆 pen 朋 peng 棚 peng 膨 peng 捧 peng 碰 peng 烹 peng 蓬 peng 篷 peng 鹏 peng 霹 pi 皮 pi 疲 pi 脾 pi 啤 pi 披 pi 劈 pi 匹 pi 屁 pi 辟 pi 僻 pi 譬 pi 篇 pian 偏 pian 翩 pian 扁 pian 片 pian 骗 pian 飘 piao 漂 piao 朴 piao 瓢 piao 拼 pin 贫 pin 频 pin 品 pin 聘 pin 乒 ping 苹 ping 评 ping 平 ping 萍 ping 凭 ping 瓶 ping 屏 ping 姘 ping 坡 po 泼 po 颇 po 婆 po 破 po 迫 po 魄 po 剖 pou 抔 pou 仆 pu 扑 pu 铺 pu 噗 pu 谱 pu 浦 pu 瀑 pu 曝 pu 七 qi 妻 qi 凄 qi 萋 qi 期 qi 欺 qi 漆 qi 戚 qi 栖 qi 奇 qi 旗 qi 棋 qi 琦 qi 琪 qi 祺 qi 乞 qi 岂 qi 启 qi 起 qi 气 qi 汽 qi 弃 qi 器 qi 泣 qi 掐 qia 恰 qia 洽 qia 千 qian 迁 qian 牵 qian 铅 qian 谦 qian 签 qian 谴 qian 遣 qian 缱 qian 欠 qian 歉 qian 嵌 qian 枪 qiang 腔 qiang 锵 qiang 呛 qiang 羌 qiang 抢 qiang 强 qiang 襁 qiang 墙 qiang 蔷 qiang 樯 qiang 悄 qiao 敲 qiao 桥 qiao 乔 qiao 侨 qiao 瞧 qiao 巧 qiao 峭 qiao 窍 qiao 翘 qiao 鞘 qiao 撬 qiao 秋 qiu 求 qiu 球 qiu 囚 qiu 酋 qiu 泅 qiu 邱 qiu 楸 qiu 鳅 qiu 区 qu 曲 qu 驱 qu 屈 qu 趋 qu 躯 qu 渠 qu 蕖 qu 瞿 qu 衢 qu 龋 qu 雀 que 确 que 却 que 鹊 que 瘸 que 裙 qun 群 qun 然 ran 燃 ran 染 ran 髯 ran 嚷 rang 壤 rang 攘 rang 瓤 rang 让 rang 绕 rao 饶 rao 扰 rao 娆 rao 热 re 惹 re 仍 reng 扔 reng 冗 rong 熔 rong 融 rong 茸 rong 荣 rong 榕 rong 容 rong 溶 rong 蓉 rong 绒 rong 肉 rou 如 ru 茹 ru 儒 ru 孺 ru 蠕 ru 濡 ru 襦 ru 乳 ru 辱 ru 入 ru 褥 ru 洳 ru 阮 ruan 软 ruan 润 run 闰 run 瑞 rui 锐 rui 睿 rui 芮 rui 若 ruo 弱 ruo 偌 ruo 撒 sa 洒 sa 萨 sa 卅 sa 腮 sai 塞 sai 赛 sai 三 san 伞 san 散 san 叁 san 馓 san 桑 sang 嗓 sang 丧 sang 搡 sang 搔 sao 骚 sao 扫 sao 嫂 sao 臊 sao 色 se 涩 se 啬 se 铯 se 森 sen 杀 sha 沙 sha 纱 sha 鲨 sha 刹 sha 啥 sha 傻 sha 晒 shai 筛 shai 山 shan 删 shan 杉 shan 煽 shan 闪 shan 善 shan 赡 shan 膳 shan 商 shang 伤 shang 赏 shang 上 shang 尚 shang 捎 shao 烧 shao 稍 shao 少 shao 绍 shao 哨 shao 蛇 she 设 she 射 she 涉 she 摄 she 舍 she 社 she 申 shen 伸 shen 深 shen 身 shen 神 shen 沈 shen 审 shen 婶 shen 肾 shen 甚 shen 渗 shen 慎 shen 升 sheng 生 sheng 声 sheng 胜 sheng 圣 sheng 牲 sheng 绳 sheng 省 sheng 盛 sheng 梳 shu 书 shu 输 shu 舒 shu 疏 shu 蔬 shu 熟 shu 暑 shu 鼠 shu 属 shu 署 shu 术 shu 束 shu 述 shu 树 shu 竖 shu 数 shu 帅 shuai 双 shuang 霜 shuang 爽 shuang 水 shui 睡 shui 顺 shun 瞬 shun 说 shuo 硕 shuo 丝 si 司 si 私 si 思 si 斯 si 撕 si 死 si 四 si 寺 si 似 si 饲 si 巳 si 松 song 送 song 宋 song 诵 song 苏 su 酥 su 俗 su 素 su 速 su 宿 su 塑 su 溯 su 肃 su 算 suan 虽 sui 尿 sui 髓 sui 岁 sui 他 ta 踏 ta 塌 ta 拓 ta 榻 ta 挞 ta 胎 tai 台 tai 苔 tai 抬 tai 太 tai 汰 tai 钛 tai 坍 tan 贪 tan 摊 tan 瘫 tan 滩 tan 坛 tan 弹 tan 谭 tan 潭 tan 檀 tan 痰 tan 坦 tan 毯 tan 叹 tan 碳 tan 探 tan 倜 ti 涕 ti 提 ti 题 ti 蹄 ti 体 ti 剃 ti 替 ti 屉 ti 踢 ti 涕 ti 梯 ti 剃 ti 涕 ti 惕 ti 剔 ti 踢 ti 天 tian 添 tian 田 tian 甜 tian 填 tian 挑 tiao 条 tiao 跳 tiao 铁 tie 帖 tie 听 ting 厅 ting 汀 ting 亭 ting 停 ting 婷 ting 庭 ting 挺 ting 艇 ting 通 tong 同 tong 铜 tong 童 tong 桶 tong 统 tong 痛 tong 偷 tou 头 tou 投 tou 透 tou 凸 tu 秃 tu 图 tu 徒 tu 途 tu 涂 tu 屠 tu 土 tu 吐 tu 兔 tu 湍 tuan 团 tuan 推 tui 腿 tui 退 tui 吞 tun 屯 tun 拖 tuo 脱 tuo 驼 tuo 妥 tuo 挖 wa 蛙 wa 洼 wa 娃 wa 瓦 wa 袜 wa 歪 wai 外 wai 弯 wan 湾 wan 丸 wan 完 wan 玩 wan 顽 wan 挽 wan 晚 wan 万 wan 腕 wan 汪 wang 王 wang 网 wang 往 wang 忘 wang 旺 wang 妄 wang 望 wang 危 wei 威 wei 微 wei 为 wei 围 wei 唯 wei 维 wei 伟 wei 伪 wei 尾 wei 委 wei 萎 wei 卫 wei 未 wei 位 wei 味 wei 畏 wei 胃 wei 喂 wei 慰 wei 魏 wei 温 wen 文 wen 纹 wen 闻 wen 稳 wen 问 wen 翁 weng 窝 wo 蜗 wo 我 wo 卧 wo 握 wo 乌 wu 污 wu 巫 wu 屋 wu 无 wu 吴 wu 五 wu 午 wu 武 wu 舞 wu 物 wu 务 wu 误 wu 悟 wu 雾 wu 夕 xi 西 xi 吸 xi 希 xi 昔 xi 析 xi 息 xi 牺 xi 悉 xi 惜 xi 稀 xi 溪 xi 锡 xi 熄 xi 膝 xi 习 xi 席 xi 袭 xi 喜 xi 洗 xi 系 xi 细 xi 戏 xi 瞎 xi 匣 xi 侠 xi 狭 xi 峡 xi 霞 xi 下 xia 吓 xia 夏 xia 仙 xian 先 xian 纤 xian 掀 xian 鲜 xian 闲 xian 弦 xian 咸 xian 嫌 xian 衔 xian 显 xian 险 xian 县 xian 现 xian 线 xian 限 xian 宪 xian 陷 xian 献 xian 馅 xian 羡 xian 腺 xian 箱 xiang 乡 xiang 相 xiang 香 xiang 湘 xiang 厢 xiang 镶 xiang 详 xiang 降 xiang 项 xiang 象 xiang 像 xiang 橡 xiang 向 xiang 巷 xiang 象 xiang 消 xiao 销 xiao 小 xiao 晓 xiao 孝 xiao 校 xiao 笑 xiao 效 xiao 啸 xiao 些 xie 歇 xie 鞋 xie 协 xie 斜 xie 携 xie 写 xie 泄 xie 卸 xie 屑 xie 械 xie 心 xin 辛 xin 锌 xin 新 xin 薪 xin 信 xin 星 xing 腥 xing 行 xing 形 xing 刑 xing 型 xing 幸 xing 性 xing 姓 xing 兴 xing 凶 xiong 兄 xiong 匈 xiong 雄 xiong 熊 xiong 休 xiu 修 xiu 羞 xiu 朽 xiu 秀 xiu 绣 xiu 袖 xiu 嗅 xiu 徐 xu 许 xu 序 xu 叙 xu 绪 xu 续 xu 絮 xu 蓄 xu 轩 xu 宣 xu 玄 xu 悬 xu 旋 xu 玄 xu 选 xuan 玄 xu 穴 xu 学 xue 雪 xue 血 xue 寻 xun 巡 xun 询 xun 训 xun 讯 xun 逊 xun 压 ya 鸦 ya 押 ya 鸭 ya 牙 ya 芽 ya 崖 ya 涯 ya 哑 ya 雅 ya 轧 ya 亚 yan 烟 yan 淹 yan 腌 yan 严 yan 言 yan 岩 yan 沿 yan 炎 yan 研 yan 盐 yan 颜 yan 衍 yan 眼 yan 演 yan 雁 yan 燕 yan 厌 yan 彦 yan 验 yan 谚 yan 扬 yang 羊 yang 阳 yang 杨 yang 洋 yang 仰 yang 养 yang 氧 yang 样 yang 痒 yang 漾 yang 妖 yao 腰 yao 邀 yao 摇 yao 遥 yao 瑶 yao 咬 yao 药 yao 要 yao 耀 yao 椰 ye 爷 ye 野 ye 也 ye 业 ye 叶 ye 页 ye 夜 ye液 ye 衣 yi 医 yi 依 yi 仪 yi 宜 yi 移 yi 遗 yi 疑 yi 姨 yi 沂 yi 仪 yi 宜 yi 遗 yi 乙 yi 已 yi 以 yi 椅 yi 蚁 yi 倚 yi 义 yi 亿 yi 忆 yi 艺 yi 议 yi 译 yi 异 yi 易 yi 疫 yi 役 yi 逸 yi 意 yi 溢 yi 毅 yi 翼 yi 因 yin 阴 yin 音 yin 银 yin 引 yin 饮 yin 隐 yin 印 yin 英 yin 樱 yin 鹰 yin 应 ying 迎 ying 盈 ying 营 ying 蝇 ying 赢 ying 影 ying 硬 ying 映 ying 哟 yo 拥 yong 佣 yong 涌 yong 踊 yong 蛹 yong 庸 yong 永 yong 咏 yong 泳 yong 勇 yong 用 yong 优 yu 忧 yu 悠 yu 尤 yu 由 yu 邮 yu 犹 yu 油 yu 游 yu 友 yu 有 yu 又 yu 右 yu 幼 yu 于 yu 予 yu 余 yu 鱼 yu 渔 yu 愉 yu 愚 yu 榆 yu 与 yu 宇 yu 羽 yu 雨 yu 语 yu 玉 yu 育 yu 浴 yu 预 yu 域 yu 欲 yu 遇 yu 御 yu 誉 yu 豫 yu 冤 yuan 园 yuan 原 yuan 圆 yuan 援 yuan 缘 yuan 源 yuan 猿 yuan 远 yuan 院 yuan 愿 yuan 月 yue 乐 yue 岳 yue 阅 yue 越 yue 跃 yue 云 yun 匀 yun 允 yun 陨 yun 运 yun 韵 yun 砸 za 杂 za 咱 za 攒 za 载 zai 宰 zai 窄 zhai 债 zhai 寨 zhai 沾 zhan 粘 zhan 展 zhan 斩 zhan 占 zhan 战 zhan 站 zhan 张 zhang 章 zhang 彰 zhang 樟 zhang 掌 zhang 丈 zhang 仗 zhang 帐 zhang 账 zhang 障 zhang 胀 zhang 招 zhao 昭 zhao 找 zhao 沼 zhao 照 zhao 罩 zhao 遮 zhe 折 zhe 哲 zhe 者 zhe 这 zhe 浙 zhe 针 zhen 侦 zhen 真 zhen 珍 zhen 诊 zhen 枕 zhen 阵 zhen 镇 zhen 震 zhen 争 zheng 征 zheng 挣 zheng 睁 zheng 蒸 zheng 正 zheng 政 zheng 症 zheng 之 zhi 支 zhi 汁 zhi 芝 zhi 枝 zhi 知 zhi 织 zhi 蜘 zhi 脂 zhi 执 zhi 直 zhi 值 zhi 职 zhi 植 zhi 殖 zhi 止 zhi 只 zhi 旨 zhi 纸 zhi 指 zhi 至 zhi 志 zhi 制 zhi 质 zhi 治 zhi 致 zhi 秩 zhi 智 zhi 置 zhi 中 zhong 忠 zhong 钟 zhong 终 zhong 种 zhong 肿 zhong 仲 zhong 众 zhong 重 zhong 周 zhou 洲 zhou 粥 zhou 轴 zhou 肘 zhou 皱 zhou 骤 zhou 朱 zhu 珠 zhu 猪 zhu 诸 zhu 竹 zhu 烛 zhu 主 zhu 煮 zhu 嘱 zhu 住 zhu 注 zhu 驻 zhu 柱 zhu 祝 zhu 著 zhu 蛀 zhu 铸 zhu 抓 zhua 爪 zhua 拽 zhuai 专 zhuan 砖 zhuan 转 zhuan 赚 zhuan 撰 zhuan 篆 zhuan 装 zhuang 庄 zhuang 桩 zhuang 壮 zhuang 状 zhuang 撞 zhuang 追 zhui 锥 zhui 坠 zhui 准 zhun 捉 zhuo 桌 zhuo 灼 zhuo 酌 zhuo 啄 zhuo 着 zhe 姿 zi 资 zi 滋 zi 兹 zi 紫 zi 籽 zi 子 zi 自 zi 字 zi 宗 zong 综 zong 棕 zong 踪 zong 纵 zong 走 zou 奏 zou 租 zu 足 zu 族 zu 阻 zu 组 zu 祖 zu 钻 zuan 嘴 zui 最 zui 罪 zui 醉 zui 尊 zun 昨 zuo 左 zuo 作 zuo 坐 zuo 座 zuo 做 zuo
`;

/** 解析成字 → 拼音表。重复字以第一次为准。 */
const TABLE = (() => {
    const map = new Map();
    for (const token of RAW.replace(/\s+/g, ' ').trim().split(' ')) {
        if (!token) continue;
        const ch = token[0];
        const py = token.slice(1);
        if (ch && py && !map.has(ch)) map.set(ch, py);
    }
    return map;
})();

const HAN = /[㐀-鿿]/;

/** 按词钉死的读音：字典按字给音，这些词里的字会给错。 */
const WORDS = {
    重复: ['chong', 'fu'],
    重新: ['chong', 'xin'],
    重置: ['chong', 'zhi'],
    重启: ['chong', 'qi'],
    重播: ['chong', 'bo'],
    角色: ['jue', 'se'],
    长度: ['chang', 'du'],
    反弹: ['fan', 'tan'],
    执行: ['zhi', 'xing'],
    滑行: ['hua', 'xing'],
    进行: ['jin', 'xing'],
    运行: ['yun', 'xing'],
    行为: ['xing', 'wei'],
    隐藏: ['yin', 'cang'],
    藏起: ['cang', 'qi'],
    参数: ['can', 'shu'],
    得分: ['de', 'fen'],
    得到: ['de', 'dao'],
    相差: ['xiang', 'cha'],
    切换: ['qie', 'huan'],
    还原: ['huan', 'yuan'],
    调整: ['tiao', 'zheng'],
    音调: ['yin', 'diao'],
    处理: ['chu', 'li'],
    朝向: ['chao', 'xiang'],
    转向: ['zhuan', 'xiang'],
    背景: ['bei', 'jing'],
    暂停: ['zan', 'ting'],
    发送: ['fa', 'song']
};

/** 按首字分好的词表。 */
const WORDS_BY_HEAD = (() => {
    const map = new Map();
    for (const word of Object.keys(WORDS)) {
        const list = map.get(word[0]) ?? [];
        list.push([word, WORDS[word]]);
        map.set(word[0], list);
    }
    return map;
})();

const cache = new Map();

const plain = text => {
    const lower = text.toLowerCase();
    const map = Array.from({length: lower.length}, (_, i) => i);
    return {parts: lower.split(''), han: map.map(() => false), full: lower, fullMap: map, initials: lower, initialsMap: map.slice()};
};

/** 每个字符一节：汉字是它的拼音（查不到就退回原文），别的是它自己（小写）。 */
const syllables = text => {
    const out = new Array(text.length);
    let at = 0;
    for (const ch of text) {
        out[at] = TABLE.get(ch) ?? ch.toLowerCase();
        at++;
    }
    // 多音字按词改过来。
    for (let i = 0; i < text.length; i++) {
        const candidates = WORDS_BY_HEAD.get(text[i]);
        if (!candidates) continue;
        for (const [word, sounds] of candidates) {
            if (text.startsWith(word, i)) {
                for (let k = 0; k < word.length; k++) {
                    out[i + k] = sounds[k];
                }
                i += word.length - 1;
                break;
            }
        }
    }
    return out;
};

/** 有没有汉字；没有的话拼音就是原文，不用查表。 */
export const hasHan = text => HAN.test(text);

export const spell = text => {
    const hit = cache.get(text);
    if (hit) return hit;
    let out;
    if (!hasHan(text)) {
        out = plain(text);
    } else {
        const parts = syllables(text);
        let full = '';
        let initials = '';
        const fullMap = [];
        const initialsMap = [];
        for (let i = 0; i < parts.length; i++) {
            const part = parts[i];
            for (let k = 0; k < part.length; k++) {
                full += part[k];
                fullMap.push(i);
            }
            if (part.length) {
                initials += part[0];
                initialsMap.push(i);
            }
        }
        out = {parts, han: text.split('').map(hasHan), full, fullMap, initials, initialsMap};
    }
    if (cache.size > 20000) cache.clear();
    cache.set(text, out);
    return out;
};
