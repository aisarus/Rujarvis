"""Прокси для проверки обрыва: пока есть файл-метка, связь замирает.

    python3 dead-net-proxy.py <порт> <файл-метка> <МБ в секунду>

Замирает, а не рвётся: так ведёт себя пропавший Wi-Fi, и это труднее, чем отказ.
"""

import os
import socket
import sys
import threading
import time

PORT, DEAD, RATE = int(sys.argv[1]), sys.argv[2], float(sys.argv[3]) * 1e6


def wait_alive():
    while os.path.exists(DEAD):
        time.sleep(0.5)


def pump(src, dst, limited):
    try:
        while True:
            data = src.recv(65536)
            if not data:
                break
            wait_alive()
            if limited:
                time.sleep(len(data) / RATE)
            dst.sendall(data)
    except OSError:
        pass
    finally:
        for s in (src, dst):
            try:
                s.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


def serve(client):
    try:
        head = b""
        while b"\r\n\r\n" not in head:
            part = client.recv(4096)
            if not part:
                return
            head += part
        wait_alive()
        method, target = head.split(b" ")[:2]
        if method != b"CONNECT":
            client.sendall(b"HTTP/1.1 405 Only CONNECT\r\n\r\n")
            return
        host, port = target.decode().rsplit(":", 1)
        remote = socket.create_connection((host, int(port)), timeout=30)
        remote.settimeout(None)
        client.sendall(b"HTTP/1.1 200 OK\r\n\r\n")
        threading.Thread(target=pump, args=(client, remote, False), daemon=True).start()
        pump(remote, client, True)
    except OSError:
        pass
    finally:
        client.close()


listener = socket.socket()
listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
listener.bind(("127.0.0.1", PORT))
listener.listen(256)
while True:
    threading.Thread(target=serve, args=(listener.accept()[0],), daemon=True).start()
