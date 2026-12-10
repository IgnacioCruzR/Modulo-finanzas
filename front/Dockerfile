FROM node:22-alpine AS build
WORKDIR /app
ARG VITE_RRHH_PORTAL_URL
ENV VITE_RRHH_PORTAL_URL=${VITE_RRHH_PORTAL_URL}
COPY package*.json ./
RUN --mount=type=secret,id=npm_ca \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci --no-audit --no-fund && test -x node_modules/.bin/tsc
COPY . .
RUN npm run build

FROM nginx:stable-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
