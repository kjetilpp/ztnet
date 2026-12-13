/**
 * Assigning an unlinked controller network must give it to the user picked in
 * the admin UI, not to the admin who did the picking.
 */
jest.mock("~/utils/docker", () => ({ isRunningInDocker: () => true }));
jest.mock("~/utils/rateLimit", () => () => ({
	check: jest.fn().mockResolvedValue(true),
}));
jest.mock("~/utils/mail", () => ({
	sendMailWithTemplate: jest.fn(),
	mailTemplateMap: {},
}));
jest.mock("~/utils/ztApi", () => ({
	ZT_FOLDER: "/var/lib/zerotier-one",
	get_controller_networks: jest.fn().mockResolvedValue(["owned", "released"]),
}));
jest.mock("~/server/db", () => ({
	prisma: {
		user: { findUnique: jest.fn(), update: jest.fn() },
		globalOptions: { findFirst: jest.fn() },
		network: { count: jest.fn(), findUnique: jest.fn(), findMany: jest.fn() },
	},
}));

import { appRouter } from "~/server/api/root";
import { prisma } from "~/server/db";
import type { Session } from "~/lib/authTypes";

const updateUser = prisma.user.update as jest.Mock;
const findNetwork = prisma.network.findUnique as jest.Mock;
const findNetworks = prisma.network.findMany as jest.Mock;
const findUser = prisma.user.findUnique as jest.Mock;
const findOptions = prisma.globalOptions.findFirst as jest.Mock;
const countNetworks = prisma.network.count as jest.Mock;

const assign = () =>
	caller.admin.assignNetworkToUser({ userId: "user-b", nwid: "5686b90640db97c7" });
const regularUser = (maxNetworks: number) => ({
	role: "USER",
	userGroup: { maxNetworks },
});

const caller = appRouter.createCaller({
	session: { user: { id: "admin-a", role: "ADMIN" } } as unknown as Session,
	wss: null,
	prisma: prisma as never,
	res: null,
	req: null,
});

describe("admin.assignNetworkToUser", () => {
	beforeEach(() => {
		updateUser.mockReset().mockResolvedValue({ network: [] });
		findNetwork.mockReset().mockResolvedValue(null);
		findUser.mockReset().mockResolvedValue({ role: "ADMIN", userGroup: null });
		findOptions.mockReset().mockResolvedValue({ enablePersonalNetworks: true });
		countNetworks.mockReset().mockResolvedValue(0);
	});

	it("assigns the network to the selected user", async () => {
		await caller.admin.assignNetworkToUser({
			userId: "admin-b",
			nwid: "5686b90640db97c7",
			nwname: "unlinked",
		});

		expect(updateUser).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "admin-b" },
				data: {
					network: { create: { nwid: "5686b90640db97c7", name: "unlinked" } },
				},
			}),
		);
	});

	it("reconnects a released network without taking over an owned one", async () => {
		findNetwork.mockResolvedValue({ nwid: "5686b90640db97c7" });

		await caller.admin.assignNetworkToUser({
			userId: "admin-b",
			nwid: "5686b90640db97c7",
		});

		expect(updateUser).toHaveBeenCalledWith(
			expect.objectContaining({
				data: {
					network: {
						connect: {
							nwid: "5686b90640db97c7",
							authorId: null,
							organizationId: null,
						},
					},
				},
			}),
		);
	});

	it("lists a network without an owner as unlinked", async () => {
		findNetworks.mockResolvedValue([{ nwid: "owned" }]);

		await expect(caller.admin.unlinkedNetwork({})).resolves.toEqual(["released"]);
		expect(findNetworks).toHaveBeenCalledWith({
			where: {
				OR: [{ authorId: { not: null } }, { organizationId: { not: null } }],
			},
			select: { nwid: true },
		});
	});

	it("assigns to a regular user within the group limit", async () => {
		findUser.mockResolvedValue(regularUser(2));
		countNetworks.mockResolvedValue(1);

		await assign();

		expect(updateUser).toHaveBeenCalledWith(
			expect.objectContaining({ where: { id: "user-b" } }),
		);
	});

	it("rejects a regular user who is at the group limit", async () => {
		findUser.mockResolvedValue(regularUser(1));
		countNetworks.mockResolvedValue(1);

		await expect(assign()).rejects.toThrow("maximum number of networks");
		expect(updateUser).not.toHaveBeenCalled();
	});

	it("rejects a regular user when personal networks are disabled", async () => {
		findUser.mockResolvedValue(regularUser(5));
		findOptions.mockResolvedValue({ enablePersonalNetworks: false });

		await expect(assign()).rejects.toThrow("Personal networks are disabled");
		expect(updateUser).not.toHaveBeenCalled();
	});

	it("rejects a user that does not exist", async () => {
		findUser.mockResolvedValue(null);

		await expect(assign()).rejects.toThrow("User not found");
		expect(updateUser).not.toHaveBeenCalled();
	});
});
