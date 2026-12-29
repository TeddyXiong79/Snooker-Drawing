FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production \
    PORT=16161 \
    DATA_DIR=/data \
    TZ=Asia/Shanghai

# 运行期没有任何 npm 依赖，所以不执行 npm install，也不带 node_modules。
COPY package.json ./
COPY server ./server
COPY web ./web

RUN mkdir -p /data && chown -R node:node /app /data

USER node
EXPOSE 16161
VOLUME ["/data"]

# 健康检查使用 exec 形式，x86 和 ARM 上行为一致，并跟随实际配置的端口。
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 16161) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["node", "server/index.js"]
