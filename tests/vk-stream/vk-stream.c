// SPDX-License-Identifier: MIT
// Item ICD-CALLCOST: what the guest ICD sends, message by message, to compare two builds of it (tests/vk-icd-ab.mjs).
//  live:   real compute work with dynamic offsets, push constants, two pipelines, fences and readbacks; the host runs it, and after
//          each fence the mapped memory is compared with the same sums done here
//  random: a seeded mix of binds, pipelines, pushes, scissors, draws, dispatches and descriptor writes. This program's own sendmsg
//          takes the ICD's place on the socket: nothing reaches the host, so nothing has to be valid. Before each submit every
//          256-byte block of every buffer changes, so the flush messages show which ranges the ICD listed
// Every message is hashed. Output: "ST <part> submits <n> msgs <n> bytes <n> hash <h>"; two ICDs that send the same print the same.
#define _GNU_SOURCE
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>
#include <stdint.h>
#define VK_NO_PROTOTYPES
#include <vulkan/vulkan.h>
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static PFN_vkGetInstanceProcAddr gipa;
static VkInstance inst;
static VkDevice dev;
#define IP(name) PFN_##name name = (PFN_##name)gipa(inst, #name)
#define DP(name) PFN_##name name = (PFN_##name)vkGetDeviceProcAddr(dev, #name)

static void die(const char *what, VkResult r)
{
	printf("STERR %s %d\n", what, r);
	exit(1);
}
#define CK(x, what) do { VkResult r_ = (x); if (r_ != VK_SUCCESS) die(what, r_); } while (0)

static int mode; /* 0 pass, 1 hash and pass, 2 hash and drop */
static uint64_t H, msgs, bytes;
static void hash0(void) { H = 1469598103934665603ull; msgs = bytes = 0; }
ssize_t sendmsg(int fd, const struct msghdr *m, int fl)
{
	if (!mode) return syscall(SYS_sendmsg, fd, m, fl);
	ssize_t t = 0;
	for (size_t i = 0; i < (size_t)m->msg_iovlen; i++) {
		const unsigned char *p = m->msg_iov[i].iov_base;
		size_t n = m->msg_iov[i].iov_len;
		for (size_t k = 0; k < n; k++) H = (H ^ p[k]) * 1099511628211ull;
		for (size_t k = 0; mode == 1 && k < n;) { ssize_t w = write(fd, p + k, n - k); if (w <= 0) return -1; k += w; }
		t += n;
	}
	msgs++; bytes += t;
	return t;
}
static uint32_t rs; static uint32_t rnd(uint32_t n) { rs ^= rs << 13; rs ^= rs >> 17; rs ^= rs << 5; return rs % n; }
// a.comp and b.comp beside this file: glslangValidator -V -x -o a.h a.comp
static const uint32_t spvA[] = {
#include "a.h"
};
static const uint32_t spvB[] = {
#include "b.h"
};

int main(void)
{
	void *lib = dlopen("libvulkan.so.1", RTLD_NOW);
	if (!lib) { printf("STERR dlopen %s\n", dlerror()); return 1; }
	gipa = (PFN_vkGetInstanceProcAddr)dlsym(lib, "vkGetInstanceProcAddr");
	PFN_vkCreateInstance vkCreateInstance = (PFN_vkCreateInstance)gipa(NULL, "vkCreateInstance");
	VkApplicationInfo ai = { .sType = VK_STRUCTURE_TYPE_APPLICATION_INFO, .apiVersion = VK_API_VERSION_1_1 };
	VkInstanceCreateInfo ici = { .sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO, .pApplicationInfo = &ai };
	CK(vkCreateInstance(&ici, NULL, &inst), "vkCreateInstance");
	IP(vkEnumeratePhysicalDevices); IP(vkCreateDevice); IP(vkGetDeviceProcAddr); IP(vkGetPhysicalDeviceMemoryProperties);
	uint32_t np = 1; VkPhysicalDevice pd;
	vkEnumeratePhysicalDevices(inst, &np, &pd);
	if (!np) die("no physical device", 0);
	float prio = 1;
	VkDeviceQueueCreateInfo qci = { .sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO, .queueCount = 1, .pQueuePriorities = &prio };
	VkDeviceCreateInfo dci = { .sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO, .queueCreateInfoCount = 1, .pQueueCreateInfos = &qci };
	CK(vkCreateDevice(pd, &dci, NULL, &dev), "vkCreateDevice");
	DP(vkCreateCommandPool); DP(vkAllocateCommandBuffers); DP(vkBeginCommandBuffer); DP(vkEndCommandBuffer); DP(vkResetCommandBuffer);
	DP(vkCreateDescriptorSetLayout); DP(vkCreatePipelineLayout); DP(vkCreateDescriptorPool); DP(vkAllocateDescriptorSets);
	DP(vkCreateBuffer); DP(vkGetBufferMemoryRequirements); DP(vkAllocateMemory); DP(vkBindBufferMemory); DP(vkUpdateDescriptorSets); DP(vkMapMemory);
	DP(vkCmdDrawIndexed); DP(vkCmdDraw); DP(vkCmdDispatch); DP(vkCmdBindDescriptorSets); DP(vkCmdPushConstants); DP(vkCmdSetScissor); DP(vkGetDeviceQueue); DP(vkQueueSubmit);
	DP(vkCreateShaderModule); DP(vkCreateComputePipelines); DP(vkCmdBindPipeline); DP(vkCmdPipelineBarrier); DP(vkCreateFence); DP(vkWaitForFences); DP(vkResetFences);
	VkQueue q; vkGetDeviceQueue(dev, 0, 0, &q);
	VkPhysicalDeviceMemoryProperties mp; vkGetPhysicalDeviceMemoryProperties(pd, &mp);
	enum { NB = 4, NBL = 3, NL = 5, NS = 15, NC = 3 }; const uint32_t BS = 64 << 10;
	VkBuffer buf[NB + NBL]; uint8_t *map[NB + NBL]; // the last three: the live part's
	for (int i = 0; i < NB + NBL; i++) {
		VkBufferCreateInfo bci = { .sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO, .size = BS, .usage = VK_BUFFER_USAGE_UNIFORM_BUFFER_BIT | VK_BUFFER_USAGE_STORAGE_BUFFER_BIT };
		CK(vkCreateBuffer(dev, &bci, NULL, &buf[i]), "buf");
		VkMemoryRequirements mr; vkGetBufferMemoryRequirements(dev, buf[i], &mr);
		uint32_t mt = 0;
		for (uint32_t k = 0; k < mp.memoryTypeCount; k++)
			if ((mr.memoryTypeBits & (1u << k)) && (mp.memoryTypes[k].propertyFlags & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT)) { mt = k; break; }
		VkMemoryAllocateInfo mai = { .sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO, .allocationSize = mr.size, .memoryTypeIndex = mt };
		VkDeviceMemory mem; CK(vkAllocateMemory(dev, &mai, NULL, &mem), "mem"); CK(vkBindBufferMemory(dev, buf[i], mem, 0), "bind");
		void *v; CK(vkMapMemory(dev, mem, 0, VK_WHOLE_SIZE, 0, &v), "map"); map[i] = v;
	}
	const VkDescriptorType UD = VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER_DYNAMIC, SD = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER_DYNAMIC, U = VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER, SB = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
	// layouts: one dynamic; bindings out of order with an array; none; no dynamic; more dynamic offsets than the ICD keeps (32)
	static const struct { int n; struct { uint32_t b, t, c; } e[3]; } L[NL] = { { 1, { { 0, 0, 1 } } }, { 3, { { 5, 0, 1 }, { 0, 1, 2 }, { 3, 2, 1 } } }, { 0 }, { 2, { { 1, 2, 1 }, { 0, 3, 1 } } }, { 1, { { 0, 0, 40 } } } };
	const VkDescriptorType ty[4] = { UD, SD, U, SB };
	static const uint32_t nd[NL] = { 1, 3, 0, 0, 40 };
	VkDescriptorSetLayout sl[NL];
	for (int i = 0; i < NL; i++) {
		VkDescriptorSetLayoutBinding lb[3];
		for (int k = 0; k < L[i].n; k++) lb[k] = (VkDescriptorSetLayoutBinding){ L[i].e[k].b, ty[L[i].e[k].t], L[i].e[k].c, VK_SHADER_STAGE_ALL, NULL };
		VkDescriptorSetLayoutCreateInfo lci = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO, .bindingCount = L[i].n, .pBindings = lb };
		CK(vkCreateDescriptorSetLayout(dev, &lci, NULL, &sl[i]), "dsl");
	}
	VkPushConstantRange pcr = { VK_SHADER_STAGE_ALL, 0, 64 };
	VkPipelineLayoutCreateInfo plci = { .sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO, .setLayoutCount = 1, .pSetLayouts = sl, .pushConstantRangeCount = 1, .pPushConstantRanges = &pcr };
	VkPipelineLayout pl; CK(vkCreatePipelineLayout(dev, &plci, NULL, &pl), "pl");
	VkDescriptorPoolSize ps[4] = { { UD, 400 }, { SD, 400 }, { U, 400 }, { SB, 400 } };
	VkDescriptorPoolCreateInfo dpci = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO, .maxSets = NS + 3, .poolSizeCount = 4, .pPoolSizes = ps };
	VkDescriptorPool dp; CK(vkCreateDescriptorPool(dev, &dpci, NULL, &dp), "dp");
	VkDescriptorSet ds[NS];
	for (int i = 0; i < NS; i++) {
		VkDescriptorSetAllocateInfo ai2 = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO, .descriptorPool = dp, .descriptorSetCount = 1, .pSetLayouts = &sl[i % NL] };
		CK(vkAllocateDescriptorSets(dev, &ai2, &ds[i]), "ds");
	}
	VkCommandPoolCreateInfo pci = { .sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO, .flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT };
	VkCommandPool pool; CK(vkCreateCommandPool(dev, &pci, NULL, &pool), "pool");
	VkCommandBufferAllocateInfo cai = { .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO, .commandPool = pool, .level = VK_COMMAND_BUFFER_LEVEL_PRIMARY, .commandBufferCount = NC };
	VkCommandBuffer cb[NC]; CK(vkAllocateCommandBuffers(dev, &cai, cb), "cb");
	VkCommandBufferBeginInfo cbi = { .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO };

	// live: A is d0[i] = d0[i] * 3 + u.x + k (sets 0, 1); B is d2[i] = d2[i] + d0[i] * u.y + k (sets 0, 1, 2)
	VkDescriptorSetLayout ll[3]; VkDescriptorSet ld[3]; VkPipeline pipe[2];
	for (int i = 0; i < 3; i++) {
		VkDescriptorSetLayoutBinding lb = { 0, i == 1 ? UD : SD, 1, VK_SHADER_STAGE_COMPUTE_BIT, NULL };
		VkDescriptorSetLayoutCreateInfo lci = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO, .bindingCount = 1, .pBindings = &lb };
		CK(vkCreateDescriptorSetLayout(dev, &lci, NULL, &ll[i]), "live dsl");
		VkDescriptorSetAllocateInfo ai2 = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO, .descriptorPool = dp, .descriptorSetCount = 1, .pSetLayouts = &ll[i] };
		CK(vkAllocateDescriptorSets(dev, &ai2, &ld[i]), "live ds");
		VkDescriptorBufferInfo bi = { buf[NB + i], 0, 256 };
		VkWriteDescriptorSet wr = { .sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, .dstSet = ld[i], .descriptorCount = 1, .descriptorType = lb.descriptorType, .pBufferInfo = &bi };
		vkUpdateDescriptorSets(dev, 1, &wr, 0, NULL);
	}
	VkPushConstantRange lpr = { VK_SHADER_STAGE_COMPUTE_BIT, 0, 4 };
	VkPipelineLayoutCreateInfo lpi = { .sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO, .setLayoutCount = 3, .pSetLayouts = ll, .pushConstantRangeCount = 1, .pPushConstantRanges = &lpr };
	VkPipelineLayout lp; CK(vkCreatePipelineLayout(dev, &lpi, NULL, &lp), "live pl");
	for (int i = 0; i < 2; i++) {
		VkShaderModuleCreateInfo si = { .sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO, .codeSize = i ? sizeof spvB : sizeof spvA, .pCode = i ? spvB : spvA };
		VkShaderModule sm; CK(vkCreateShaderModule(dev, &si, NULL, &sm), "shader");
		VkComputePipelineCreateInfo ci = { .sType = VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO, .layout = lp,
			.stage = { .sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .stage = VK_SHADER_STAGE_COMPUTE_BIT, .module = sm, .pName = "main" } };
		CK(vkCreateComputePipelines(dev, VK_NULL_HANDLE, 1, &ci, NULL, &pipe[i]), "pipeline");
	}
	VkFenceCreateInfo fci = { .sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO };
	VkFence fence; CK(vkCreateFence(dev, &fci, NULL, &fence), "fence");
	uint32_t *g0 = (uint32_t *)map[NB], *gu = (uint32_t *)map[NB + 1], *g2 = (uint32_t *)map[NB + 2], W = BS / 4, wrong = 0, lsub = 0, ldisp = 0;
	uint32_t *m0 = malloc(BS), *m2 = malloc(BS);
	rs = 77; hash0(); mode = 1;
	for (uint32_t i = 0; i < W; i++) { g0[i] = m0[i] = rnd(1 << 20); g2[i] = m2[i] = rnd(1 << 20); gu[i] = rnd(1 << 20); }
	for (int it = 0; it < 100; it++) {
		for (uint32_t i = 0, n = rnd(40); i < n; i++) { uint32_t o = rnd(W); g0[o] = m0[o] = rnd(1 << 20); o = rnd(W); g2[o] = m2[o] = rnd(1 << 20); gu[rnd(W)] = rnd(1 << 20); }
		uint32_t nc = 1 + rnd(NC);
		for (uint32_t c = 0; c < nc; c++) {
			VkCommandBuffer x = cb[c];
			vkResetCommandBuffer(x, 0); vkBeginCommandBuffer(x, &cbi);
			uint32_t of[3], b = 0, k = 0;
			for (uint32_t o = 0, n = 1 + rnd(8); o < n; o++, ldisp++) {
				if (!o || !rnd(3)) { b = rnd(2); vkCmdBindPipeline(x, VK_PIPELINE_BIND_POINT_COMPUTE, pipe[b]); }
				for (int i = 0; i < 3; i++) if (!o || !rnd(3)) { of[i] = rnd(12) * 256; vkCmdBindDescriptorSets(x, VK_PIPELINE_BIND_POINT_COMPUTE, lp, i, 1, &ld[i], 1, &of[i]); }
				if (!o || !rnd(3)) { k = rnd(1 << 20); vkCmdPushConstants(x, lp, VK_SHADER_STAGE_COMPUTE_BIT, 0, 4, &k); }
				uint32_t gr = 1 + rnd(4);
				vkCmdDispatch(x, gr, 1, 1);
				VkMemoryBarrier mb = { .sType = VK_STRUCTURE_TYPE_MEMORY_BARRIER, .srcAccessMask = VK_ACCESS_SHADER_WRITE_BIT, .dstAccessMask = VK_ACCESS_SHADER_READ_BIT | VK_ACCESS_SHADER_WRITE_BIT | VK_ACCESS_HOST_READ_BIT };
				vkCmdPipelineBarrier(x, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT | VK_PIPELINE_STAGE_HOST_BIT, 0, 1, &mb, 0, NULL, 0, NULL);
				uint32_t *d = m0 + of[0] / 4, *e = m2 + of[2] / 4, *u = gu + of[1] / 4;
				for (uint32_t i = 0; i < 16 * gr; i++) if (b) e[i] += d[i] * u[1] + k; else d[i] = d[i] * 3 + u[0] + k;
			}
			vkEndCommandBuffer(x);
		}
		uint32_t cut = rnd(2) ? rnd(nc) : 0; // sometimes a submit without a fence goes first
		VkSubmitInfo si[2] = { { .sType = VK_STRUCTURE_TYPE_SUBMIT_INFO, .commandBufferCount = cut, .pCommandBuffers = cb }, { .sType = VK_STRUCTURE_TYPE_SUBMIT_INFO, .commandBufferCount = nc - cut, .pCommandBuffers = cb + cut } };
		if (cut) { CK(vkQueueSubmit(q, 1, &si[0], VK_NULL_HANDLE), "live submit"); lsub++; }
		CK(vkQueueSubmit(q, 1, &si[1], fence), "live submit"); lsub++;
		CK(vkWaitForFences(dev, 1, &fence, VK_TRUE, 30000000000ull), "wait"); CK(vkResetFences(dev, 1, &fence), "reset");
		for (uint32_t i = 0; i < W; i++) wrong += (g0[i] != m0[i]) + (g2[i] != m2[i]);
	}
	printf("ST live submits %u dispatches %u msgs %llu bytes %llu hash %016llx wrong %u\n", lsub, ldisp, (unsigned long long)msgs, (unsigned long long)bytes, (unsigned long long)H, wrong); fflush(stdout);

	mode = 2; // from here nothing reaches the host, and nothing below waits for an answer
#define WRITE(s_) do { int s1 = (s_), l1 = s1 % NL; for (int k = 0; k < L[l1].n; k++) for (uint32_t e = 0; e < L[l1].e[k].c; e++) { \
		VkDescriptorBufferInfo bi = { buf[rnd(NB)], rnd(64) * 256, rnd(6) ? 16 + rnd(60) * 16 : VK_WHOLE_SIZE }; \
		VkWriteDescriptorSet wr = { .sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, .dstSet = ds[s1], .dstBinding = L[l1].e[k].b, .dstArrayElement = e, .descriptorCount = 1, .descriptorType = ty[L[l1].e[k].t], .pBufferInfo = &bi }; \
		vkUpdateDescriptorSets(dev, 1, &wr, 0, NULL); } } while (0)
	uint32_t stamp = 0, calls = 0;
	for (int seed = 1; seed <= 6; seed++) {
		rs = seed * 2654435761u; hash0(); uint32_t subs = 0;
		for (int i = 0; i < NS; i++) WRITE(i);
		for (int it = 0; it < 60; it++) {
			uint32_t nc = 1 + rnd(NC);
			for (uint32_t c = 0; c < nc; c++) {
				VkCommandBuffer x = cb[c];
				vkResetCommandBuffer(x, 0); vkBeginCommandBuffer(x, &cbi);
				uint32_t ops = 1 + rnd(rnd(4) ? 12 : 120);
				for (uint32_t o = 0; o < ops; o++, calls++) {
					uint32_t k = rnd(100);
					if (k < 45) {
						uint32_t n = 1 + rnd(3), first = rnd(20) ? rnd(6) : rnd(10), no = 0, off[130]; VkDescriptorSet s[3];
						for (uint32_t i = 0; i < n; i++) { uint32_t z = rnd(8) ? rnd(3) * NL + rnd(4) : rnd(NS); s[i] = ds[z]; for (uint32_t d = 0; d < nd[z % NL]; d++) off[no++] = rnd(6) * 256; }
						vkCmdBindDescriptorSets(x, rnd(5) ? VK_PIPELINE_BIND_POINT_GRAPHICS : VK_PIPELINE_BIND_POINT_COMPUTE, pl, first, n, s, no, off);
					} else if (k < 55) { uint32_t pc[16]; for (int i = 0; i < 16; i++) pc[i] = rnd(1 << 30); uint32_t o1 = rnd(16); vkCmdPushConstants(x, pl, VK_SHADER_STAGE_ALL, 4 * o1, 4 * (1 + rnd(16 - o1)), pc); }
					else if (k < 65) { VkRect2D r[4]; uint32_t n = 1 + rnd(4); for (uint32_t i = 0; i < n; i++) r[i] = (VkRect2D){ { rnd(100), rnd(100) }, { 1 + rnd(500), 1 + rnd(500) } }; vkCmdSetScissor(x, rnd(3), n, r); }
					else if (k < 85) vkCmdDrawIndexed(x, rnd(999), 1 + rnd(3), rnd(9), rnd(5), rnd(2));
					else if (k < 91) vkCmdDraw(x, rnd(999), 1, rnd(9), 0);
					else if (k < 94) vkCmdDispatch(x, 1 + rnd(9), 1, 1);
					else if (k < 98) vkCmdBindPipeline(x, rnd(2) ? VK_PIPELINE_BIND_POINT_GRAPHICS : VK_PIPELINE_BIND_POINT_COMPUTE, pipe[rnd(2)]);
					else WRITE(rnd(NS)); // moves the sets' generation: everything is marked again
				}
				vkEndCommandBuffer(x);
			}
			stamp++;
			for (int i = 0; i < NB; i++) for (uint32_t o = 0; o < BS; o += 256) { uint32_t v = stamp * 65536 + o + i; memcpy(map[i] + o, &v, 4); memcpy(map[i] + o + 128, &v, 4); }
			VkSubmitInfo si = { .sType = VK_STRUCTURE_TYPE_SUBMIT_INFO, .commandBufferCount = nc, .pCommandBuffers = cb };
			CK(vkQueueSubmit(q, 1, &si, VK_NULL_HANDLE), "submit"); subs++;
		}
		printf("ST seed%d submits %u msgs %llu bytes %llu hash %016llx\n", seed, subs, (unsigned long long)msgs, (unsigned long long)bytes, (unsigned long long)H); fflush(stdout);
	}
	printf("STCALLS %u\nSTDONE\n", calls); fflush(stdout);
	_exit(0); // no teardown: the host saw none of this
}
