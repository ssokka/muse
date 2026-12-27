FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py safety_limits.py gateway.py ./
COPY static ./static
RUN useradd -r -u 10001 airoom && mkdir -p /app/data && chown -R airoom /app
USER airoom
EXPOSE 8080
CMD ["python3", "app.py"]
