# Amazon's own tool for sealing an image. Its version is part of the fingerprint (it adds the
# kernel), so it is pinned too. Only the two packages: the rest is for running enclaves.
FROM public.ecr.aws/amazonlinux/amazonlinux:2023@sha256:9e9af0f7601231ecd771b27e649d6a6e857f3b527d269950c648cc5eaf4cfa1f
RUN cd /tmp && dnf install -y -q dnf-plugins-core \
 && dnf download -q aws-nitro-enclaves-cli-1.5.4-0.amzn2023 aws-nitro-enclaves-cli-devel-1.5.4-0.amzn2023 \
 && rpm -K *.rpm && rpm -i --nodeps --noscripts *.rpm && rm *.rpm && dnf clean all \
 && mkdir -p /var/log/nitro_enclaves /run/nitro_enclaves && touch /var/log/nitro_enclaves/nitro_enclaves.log
