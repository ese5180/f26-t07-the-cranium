FROM public.ecr.aws/docker/library/python:3.12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir boto3==1.43.111

WORKDIR /builder
COPY cranium_ota.py delta_sources.py build.py ./
USER 10001:10001
ENTRYPOINT ["python3", "build.py"]
