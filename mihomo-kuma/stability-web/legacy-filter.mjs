// Frozen v1 wire aliases. Never use translated labels for persisted filters.
export const wireValues = {
  "speedState": {
    "none": "无有效数据",
    "failed": "全部失败",
    "few": "样本不足",
    "success": "有成功样本",
    "failure": "含有效失败",
    "invalid": "含无效检测",
    "inherited": "含兼容历史"
  },
  "online": {
    "up": "在线",
    "down": "离线"
  },
  "ranked": {
    "ranked": "正式榜",
    "observing": "观察中"
  },
  "verified": {
    "verified": "已核验",
    "unverified": "未核验"
  },
  "residential": {
    "yes": "是",
    "no": "否"
  }
};

// Tags are persisted operands. Match existing templates even across locales.
export const ruleTags = Object.freeze({
  "excellentNodes": "优秀节点",
  "announcedIp": "广播IP",
  "highVariation": "高波动",
  "lowSpeedWatch": "低速观察",
  "customTag": "自定义标签",
  "highLatency": "高延迟",
  "newTag": "新标签"
});
