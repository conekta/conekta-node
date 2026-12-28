import { execFileSync } from "child_process";
import * as fs from "fs";
import * as https from "https";
import { AddressInfo } from "net";
import * as os from "os";
import * as path from "path";
import { Configuration, CustomersApi } from "../index";

describe("TLS verification", () => {
    const originalCa = https.globalAgent.options.ca;
    let directory: string;
    let server: https.Server;
    let receivedAuthorizations: Array<string | undefined>;

    const createCertificate = (hostname: string) => {
        const keyPath = path.join(directory, `${hostname}.key`);
        const certPath = path.join(directory, `${hostname}.crt`);
        execFileSync("openssl", [
            "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            "-keyout", keyPath,
            "-out", certPath,
            "-subj", `/CN=${hostname}`,
            "-addext", `subjectAltName=DNS:${hostname}`,
        ], { stdio: "pipe" });
        return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
    };

    const startServer = async (credentials: { key: Buffer; cert: Buffer }) => {
        server = https.createServer(credentials, (request, response) => {
            receivedAuthorizations.push(request.headers.authorization);
            response.setHeader("Content-Type", "application/json");
            response.end(JSON.stringify({ data: [] }));
        });
        await new Promise<void>((resolve) => server.listen(0, resolve));
    };

    const getCustomers = () => {
        const { port } = server.address() as AddressInfo;
        const configuration = new Configuration({
            accessToken: "key_test",
            basePath: `https://localhost:${port}`,
        });
        return new CustomersApi(configuration).getCustomers();
    };

    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), "conekta-tls-"));
        receivedAuthorizations = [];
    });

    afterEach(async () => {
        https.globalAgent.options.ca = originalCa;
        https.globalAgent.destroy();
        await new Promise((resolve) => server.close(resolve));
        fs.rmSync(directory, { recursive: true, force: true });
    });

    it("rejects self-signed certificates by default", async () => {
        await startServer(createCertificate("localhost"));

        await expect(getCustomers()).rejects.toMatchObject({ code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
        expect(receivedAuthorizations).toEqual([]);
    });

    it("rejects trusted certificates issued for another hostname", async () => {
        const credentials = createCertificate("evil.invalid");
        https.globalAgent.options.ca = credentials.cert;
        await startServer(credentials);

        await expect(getCustomers()).rejects.toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
        expect(receivedAuthorizations).toEqual([]);
    });

    it("accepts trusted certificates issued for the requested hostname", async () => {
        const credentials = createCertificate("localhost");
        https.globalAgent.options.ca = credentials.cert;
        await startServer(credentials);

        const response = await getCustomers();

        expect(response.status).toBe(200);
        expect(receivedAuthorizations).toEqual(["Bearer key_test"]);
    });
});
