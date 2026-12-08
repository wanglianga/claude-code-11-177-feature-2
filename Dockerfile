FROM python:3.12-slim

WORKDIR /app
COPY lab.py /app/lab.py
COPY dist/ /app/dist/
# 客户交付素材位于公开站点根目录之外，仅 /client/* 凭客户会话 Cookie 读取
COPY client-delivery/ /app/client-delivery/
# 未获准公开的待审素材（P3），运行时不挂载到任何静态路由，仅随仓库留档
COPY staging/ /app/staging/

EXPOSE 8000
# 与本地开发同一入口：lab.py 托管 dist/ 发布版并提供撤回/客户会话 API
CMD ["python", "lab.py", "dist", "--host", "0.0.0.0", "--port", "8000"]
