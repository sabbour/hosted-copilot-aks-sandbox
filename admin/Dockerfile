FROM nginxinc/nginx-unprivileged:1.27-alpine
# Serve the vanilla HTML/JS portal directly — no build step needed.
COPY portal/ /usr/share/nginx/html/
RUN printf 'server {\n  listen 8080;\n  root /usr/share/nginx/html;\n  index index.html;\n  location / {\n    try_files $uri $uri/ /index.html;\n  }\n}\n' > /etc/nginx/conf.d/default.conf
EXPOSE 8080
