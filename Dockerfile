FROM node:24-bookworm-slim
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --chown=node:node _cabinet/ ./_cabinet/
RUN node _cabinet/build.mjs
USER node
EXPOSE 8080
CMD ["node", "_cabinet/node-server.mjs"]
