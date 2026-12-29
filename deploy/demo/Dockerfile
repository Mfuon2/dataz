# 演示镜像：在官方发布镜像上叠加首次启动播种逻辑与示例数据。
FROM Mfuon2/dataz:latest

RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

COPY seed/connections.json /seed/connections.json
COPY seed/entrypoint.sh /seed/entrypoint.sh
RUN chmod +x /seed/entrypoint.sh

ENTRYPOINT ["/seed/entrypoint.sh"]
