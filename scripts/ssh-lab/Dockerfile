FROM alpine:3.21

RUN apk add --no-cache openssh-server socat \
  && adduser -D -s /bin/sh nastech \
  && passwd -d nastech \
  && mkdir -p /var/run/sshd /home/nastech/.ssh \
  && chmod 700 /home/nastech/.ssh \
  && ssh-keygen -A

COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 22

ENTRYPOINT ["/entrypoint.sh"]
