function lazyClient(load, name) {
    const clients = new Map();
    return async (operation, input, region) => {
        const sdk = await load();
        if (!clients.has(region)) {
            clients.set(region, new sdk[name]({ region }));
        }
        return clients.get(region).send(new sdk[operation + "Command"](input));
    };
}

async function revisions(ecs, cluster, service) {
    const deployments = [];
    let nextToken;
    for (let page = 0; page < 3; page++) {
        const result = await ecs("ListServiceDeployments", { cluster, service, maxResults: 20, nextToken });
        deployments.push(...result.serviceDeployments);
        nextToken = result.nextToken;
        if (!nextToken) break;
    }
    const arns = [...new Set(deployments.map(item => item.targetServiceRevisionArn))];
    const byArn = new Map();
    while (arns.length) {
        const result = await ecs("DescribeServiceRevisions", { serviceRevisionArns: arns.splice(0, 20) });
        for (const revision of result.serviceRevisions ?? []) {
            byArn.set(revision.serviceRevisionArn, revision);
        }
    }
    return deployments.sort((a, b) => b.createdAt - a.createdAt).map(item => {
        const revision = byArn.get(item.targetServiceRevisionArn);
        if (!revision?.taskDefinition) throw new Error("Missing ECS service revision");
        return { ...item, revision };
    });
}

async function collectImages(ecs, cluster, service, deployments, registry) {
    const records = await revisions(ecs, cluster, service);
    const repositories = new Map();
    function add(images, active) {
        for (const { image, imageDigest } of images) {
            if (!image?.startsWith(registry)) continue;
            const [ref, digest] = image.slice(registry.length).split("@");
            const [repository, tag = "latest"] = ref.split(":");
            if (!repositories.has(repository)) repositories.set(repository, []);
            const id = digest || imageDigest;
            repositories.get(repository).push({ active, id: id ? { imageDigest: id } : { imageTag: tag } });
        }
    }

    const primary = item => Number(item.status === "PRIMARY");
    for (const { taskDefinition } of [...deployments].sort((a, b) => primary(b) - primary(a) || b.createdAt - a.createdAt)) {
        const match = records.find(item => item.revision.taskDefinition === taskDefinition);
        if (match?.revision.containerImages?.length) {
            add(match.revision.containerImages, true);
        } else {
            const result = await ecs("DescribeTaskDefinition", { taskDefinition });
            add(result.taskDefinition.containerDefinitions.map(({ image }) => ({ image })), true);
        }
    }
    const history = records.filter(item => item.status === "SUCCESSFUL");
    for (const { revision } of history.sort((a, b) => b.finishedAt - a.finishedAt)) {
        add(revision.containerImages ?? [], false);
    }
    return repositories;
}

async function readImages(get, candidates, count, repository) {
    const images = new Map();
    for (const { active, id } of candidates) {
        if (!active && images.size === count) break;
        if (images.has(id.imageDigest)) continue;
        const { images: [image] = [], failures = [] } = await get([id]);
        if (!active && failures.length === 1 && failures[0].failureCode === "ImageNotFound") {
            console.warn(`${repository}: missing historical image ${id.imageDigest ?? id.imageTag}`);
            continue;
        }
        const digest = image?.imageId?.imageDigest;
        if (failures.length || !digest || !image.imageManifest || (id.imageDigest && id.imageDigest !== digest)) {
            throw new Error(`Cannot read ${id.imageDigest ?? id.imageTag}: ${failures[0]?.failureCode ?? "invalid image"}`);
        }
        images.set(digest, image);
        if (images.size > count) throw new Error(`More than ${count} images in use`);
    }
    return images;
}

async function protect(ecr, repositoryName, registryId, tags, candidates) {
    const target = { repositoryName, registryId };
    const get = imageIds => ecr("BatchGetImage", { ...target, imageIds });
    const images = await readImages(get, candidates, tags.length, repositoryName);
    if (!images.size) return;
    const digests = [...images.keys()];
    const wanted = tags.map((_, i) => digests[i] ?? digests[0]);
    const result = await get(tags.map(imageTag => ({ imageTag })));
    const current = new Map();
    for (const { imageId } of result.images ?? []) {
        if (!imageId.imageDigest) throw new Error("Missing tag digest");
        current.set(imageId.imageTag, imageId.imageDigest);
    }
    for (const { imageId, failureCode } of result.failures ?? []) {
        if (failureCode !== "ImageNotFound") throw new Error(`Cannot read tags: ${failureCode}`);
        current.set(imageId.imageTag, null);
    }
    if (!tags.every(tag => current.has(tag))) throw new Error("Incomplete tag lookup");

    // Recompute after each write. Cycles with no safe move already cover the needed set.
    for (;;) {
        const index = tags.findIndex((tag, i) => {
            const old = current.get(tag);
            return old !== wanted[i] && (!images.has(old) || tags.some(t => t !== tag && current.get(t) === old));
        });
        if (index < 0) return;
        const imageTag = tags[index];
        const imageDigest = wanted[index];
        const { imageManifest, imageManifestMediaType } = images.get(imageDigest);
        try {
            await ecr("PutImage", { ...target, imageTag, imageDigest, imageManifest, imageManifestMediaType });
        } catch (error) {
            if (error.name === "ImageTagAlreadyExistsException") {
                throw new Error(`Repository does not allow moving tag ${imageTag}`);
            }
            if (error.name !== "ImageAlreadyExistsException") throw error;
        }
        current.set(imageTag, imageDigest);
        console.log(`${repositoryName}: ${imageTag} -> ${imageDigest}`);
    }
}

function parseService(arn) {
    const match = typeof arn === "string" && /^arn:aws[a-z-]*:ecs:([a-z0-9-]+):(\d{12}):service\/([\w-]+)\/([\w-]+)$/.exec(arn);
    if (!match) throw new Error("Expected a long ECS service ARN");
    const [, region, account, cluster, name] = match;
    return { region, account, cluster, name };
}

export function createHandler({
    ecs = lazyClient(() => import("@aws-sdk/client-ecs"), "ECSClient"),
    ecr = lazyClient(() => import("@aws-sdk/client-ecr"), "ECRClient"),
    env,
} = {}) {
    return async event => {
        const { PROTECTED_IMAGES, PROTECTED_IMAGE_TAG: prefix = "ProtectedImage" } = env ?? process.env;
        if (!/^(?:[2-9]|1\d|20)$/.test(PROTECTED_IMAGES)) throw new Error("Invalid PROTECTED_IMAGES");
        const count = Number(PROTECTED_IMAGES);
        if (typeof prefix !== "string" || !/^\w[\w.-]*$/.test(prefix) || `${prefix}-x-${count}`.length > 128) {
            throw new Error("Invalid PROTECTED_IMAGE_TAG");
        }
        const errors = [];
        const record = (label, error) => errors.push(`${label}: ${error.message}`);

        function checkLength(name) {
            if (`${prefix}-${name}-${count}`.length > 128) throw new Error("Protection tag exceeds 128 characters");
        }

        async function reconcile({ serviceArn, deployments, status }) {
            const { name, region, account, cluster } = parseService(serviceArn);
            if (status === "INACTIVE") return console.log(`${name}: inactive`);
            checkLength(name);
            const tags = Array.from({ length: count }, (_, i) => `${prefix}-${name}-${i + 1}`);
            const registry = `${account}.dkr.ecr.${region}.amazonaws.com/`;
            const repositories = await collectImages((op, input) => ecs(op, input, region), cluster, name, deployments, registry);
            for (const [repository, candidates] of repositories) {
                try {
                    await protect((op, input) => ecr(op, input, region), repository, account, tags, candidates);
                } catch (error) {
                    record(`${name}/${repository}`, error);
                }
            }
            console.log(`${name}: checked ${repositories.size} repositories`);
        }

        async function describe(cluster, services, region) {
            try {
                const result = await ecs("DescribeServices", { cluster, services }, region);
                for (const { arn, reason } of result.failures ?? []) {
                    if (reason === "MISSING") console.log(`${arn}: missing`);
                    else errors.push(`${arn}: ${reason}`);
                }
                for (const service of result.services ?? []) {
                    await reconcile(service).catch(error => record(service.serviceArn, error));
                }
            } catch (error) {
                record(services.join(", "), error);
            }
        }

        async function scan(cluster) {
            const region = cluster.startsWith("arn:") ? cluster.split(":")[3] : undefined;
            let nextToken;
            do {
                const result = await ecs("ListServices", { cluster, nextToken }, region);
                for (let i = 0; i < result.serviceArns.length; i += 10) {
                    await describe(cluster, result.serviceArns.slice(i, i + 10), region);
                }
                nextToken = result.nextToken;
            } while (nextToken);
        }

        if (event?.source === "aws.ecs" && event["detail-type"] === "ECS Deployment State Change") {
            const arn = Array.isArray(event.resources) && event.resources[0];
            const { cluster, region, name } = parseService(arn);
            checkLength(name);
            await describe(cluster, [arn], region);
        } else if (Array.isArray(event?.clusters) && event.clusters.length &&
            event.clusters.every(value => typeof value === "string" && /^(?:arn:aws[a-z-]*:ecs:[a-z0-9-]+:\d{12}:cluster\/)?[\w-]+$/.test(value))) {
            for (const cluster of event.clusters) await scan(cluster).catch(error => record(cluster, error));
        } else {
            throw new Error("Unsupported event");
        }
        if (errors.length) throw new Error(errors.join("\n"));
    };
}

export const handler = createHandler();
