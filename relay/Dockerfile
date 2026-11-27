FROM node:22-alpine
WORKDIR /app
COPY relay.js .
USER node
ENV PORT=8765
EXPOSE 8765
CMD ["node", "relay.js"]
