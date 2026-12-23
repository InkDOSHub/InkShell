// SPDX-License-Identifier: MIT
// gfxload SECONDS [present]: a Vulkan load shaped like GZDoom's console, many small draws ("DEMO1", docs/COMPARE.md), with no window and no game to
// install: 1,390 indexed draws, each with two new uniform blocks (695 KiB in 39 pieces) and ~300 KiB of commands, drawn into a
// 640x400 image. With "present" each frame is shown before the next one starts, as a game does (a swapchain without a window);
// without it frames are only submitted. It calls the page's Vulkan driver directly, without Khronos' loader, so nothing has to be installed. It only draws; the driver prints the numbers (KWVK_STATS=1 KWVK_WIN_AB=1, see gfxtest.sh).
#define VK_NO_PROTOTYPES
#include <vulkan/vulkan.h>
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "spv.h"

#define DRAWS 1390
#define PER 36 /* draws in one piece of the buffer */
#define PIECE (PER * 512 + 4096)
static PFN_vkGetInstanceProcAddr gipa;
static VkInstance inst;
static VkDevice dev;
#define IP(name) PFN_##name name = (PFN_##name)gipa(inst, #name)
#define DP(name) PFN_##name name = (PFN_##name)vkGetDeviceProcAddr(dev, #name)

static double now_ns(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec * 1e9 + t.tv_nsec;
}
static void die(const char *what, VkResult r)
{
	printf("gfxload: error: %s %d\n", what, r);
	exit(1);
}
#define CK(x, what) do { VkResult r_ = (x); if (r_ != VK_SUCCESS) die(what, r_); } while (0)

int main(int argc, char **argv)
{
	void *lib = dlopen("/usr/lib/kw/libvulkan_kw.so", RTLD_NOW);
	if (!lib) { printf("gfxload: error: dlopen %s\n", dlerror()); return 1; }
	gipa = (PFN_vkGetInstanceProcAddr)dlsym(lib, "vk_icdGetInstanceProcAddr");
	PFN_vkCreateInstance vkCreateInstance = (PFN_vkCreateInstance)gipa(NULL, "vkCreateInstance");
	VkApplicationInfo ai = { .sType = VK_STRUCTURE_TYPE_APPLICATION_INFO, .apiVersion = VK_API_VERSION_1_1 };
	VkInstanceCreateInfo ici = { .sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO, .pApplicationInfo = &ai };
	CK(vkCreateInstance(&ici, NULL, &inst), "vkCreateInstance");
	IP(vkEnumeratePhysicalDevices); IP(vkCreateDevice); IP(vkGetDeviceProcAddr); IP(vkGetPhysicalDeviceMemoryProperties); IP(vkGetPhysicalDeviceProperties);
	uint32_t np = 1; VkPhysicalDevice pd;
	vkEnumeratePhysicalDevices(inst, &np, &pd);
	if (!np) die("no physical device", 0);
	VkPhysicalDeviceProperties pp; vkGetPhysicalDeviceProperties(pd, &pp);
	printf("gpu %s\n", pp.deviceName); fflush(stdout);
	float prio = 1;
	VkDeviceQueueCreateInfo qci = { .sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO, .queueCount = 1, .pQueuePriorities = &prio };
	VkDeviceCreateInfo dci = { .sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO, .queueCreateInfoCount = 1, .pQueueCreateInfos = &qci };
	CK(vkCreateDevice(pd, &dci, NULL, &dev), "vkCreateDevice");
	DP(vkCreateCommandPool); DP(vkAllocateCommandBuffers); DP(vkBeginCommandBuffer); DP(vkEndCommandBuffer); DP(vkResetCommandBuffer);
	DP(vkCreateDescriptorSetLayout); DP(vkCreatePipelineLayout); DP(vkCreateDescriptorPool); DP(vkAllocateDescriptorSets);
	DP(vkCreateBuffer); DP(vkGetBufferMemoryRequirements); DP(vkAllocateMemory); DP(vkBindBufferMemory); DP(vkUpdateDescriptorSets);
	DP(vkCmdDrawIndexed); DP(vkCmdBindDescriptorSets); DP(vkCmdPushConstants); DP(vkCmdSetScissor);
	DP(vkGetDeviceQueue); DP(vkQueueSubmit); DP(vkDeviceWaitIdle); DP(vkMapMemory); DP(vkCreateImage); DP(vkGetImageMemoryRequirements); DP(vkBindImageMemory);
	DP(vkCreateImageView); DP(vkCreateRenderPass); DP(vkCreateFramebuffer); DP(vkCreateShaderModule); DP(vkCreateGraphicsPipelines);
	DP(vkCmdBeginRenderPass); DP(vkCmdEndRenderPass); DP(vkCmdBindPipeline); DP(vkCmdBindIndexBuffer); DP(vkCmdSetViewport);
	VkQueue q; vkGetDeviceQueue(dev, 0, 0, &q);

	VkCommandPoolCreateInfo pci = { .sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO, .flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT };
	VkCommandPool pool; CK(vkCreateCommandPool(dev, &pci, NULL, &pool), "pool");
	VkCommandBufferAllocateInfo cai = { .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO, .commandPool = pool, .level = VK_COMMAND_BUFFER_LEVEL_PRIMARY, .commandBufferCount = 1 };
	VkCommandBuffer cb; CK(vkAllocateCommandBuffers(dev, &cai, &cb), "cb");

	// two sets like GZDoom: each a dynamic uniform buffer
	VkDescriptorSetLayoutBinding lb = { 0, VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER_DYNAMIC, 1, VK_SHADER_STAGE_VERTEX_BIT, NULL };
	VkDescriptorSetLayoutCreateInfo lci = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO, .bindingCount = 1, .pBindings = &lb };
	VkDescriptorSetLayout sl; CK(vkCreateDescriptorSetLayout(dev, &lci, NULL, &sl), "dsl");
	VkDescriptorSetLayout sls[2] = { sl, sl };
	VkPushConstantRange pcr = { VK_SHADER_STAGE_VERTEX_BIT, 0, 64 };
	VkPipelineLayoutCreateInfo plci = { .sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO, .setLayoutCount = 2, .pSetLayouts = sls, .pushConstantRangeCount = 1, .pPushConstantRanges = &pcr };
	VkPipelineLayout pl; CK(vkCreatePipelineLayout(dev, &plci, NULL, &pl), "pl");
	VkDescriptorPoolSize ps = { VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER_DYNAMIC, 2 };
	VkDescriptorPoolCreateInfo dpci = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO, .maxSets = 2, .poolSizeCount = 1, .pPoolSizes = &ps };
	VkDescriptorPool dp; CK(vkCreateDescriptorPool(dev, &dpci, NULL, &dp), "dp");
	VkDescriptorSetAllocateInfo dsai = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO, .descriptorPool = dp, .descriptorSetCount = 2, .pSetLayouts = sls };
	VkDescriptorSet ds[2]; CK(vkAllocateDescriptorSets(dev, &dsai, ds), "ds");
	VkBufferCreateInfo bci = { .sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO, .size = 1 << 20, .usage = VK_BUFFER_USAGE_UNIFORM_BUFFER_BIT | VK_BUFFER_USAGE_INDEX_BUFFER_BIT };
	VkBuffer buf; CK(vkCreateBuffer(dev, &bci, NULL, &buf), "buf");
	VkMemoryRequirements mr; vkGetBufferMemoryRequirements(dev, buf, &mr);
	VkPhysicalDeviceMemoryProperties mp; vkGetPhysicalDeviceMemoryProperties(pd, &mp);
	uint32_t mt = 0;
	for (uint32_t i = 0; i < mp.memoryTypeCount; i++)
		if ((mr.memoryTypeBits & (1u << i)) && (mp.memoryTypes[i].propertyFlags & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT)) { mt = i; break; }
	VkMemoryAllocateInfo mai = { .sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO, .allocationSize = mr.size, .memoryTypeIndex = mt };
	VkDeviceMemory mem; CK(vkAllocateMemory(dev, &mai, NULL, &mem), "mem");
	CK(vkBindBufferMemory(dev, buf, mem, 0), "bind");
	VkDescriptorBufferInfo bi = { buf, 0, 256 };
	VkWriteDescriptorSet wr[2] = {
		{ .sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, .dstSet = ds[0], .descriptorCount = 1, .descriptorType = VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER_DYNAMIC, .pBufferInfo = &bi },
		{ .sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, .dstSet = ds[1], .descriptorCount = 1, .descriptorType = VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER_DYNAMIC, .pBufferInfo = &bi } };
	vkUpdateDescriptorSets(dev, 2, wr, 0, NULL);
	uint8_t *map; CK(vkMapMemory(dev, mem, 0, VK_WHOLE_SIZE, 0, (void **)&map), "map");
	const uint32_t ioff = (1 << 20) - 256;
	memcpy(map + ioff, (uint16_t[]){ 0, 1, 2, 0 }, 8);

	int present = argc > 2 && !strcmp(argv[2], "present");
	uint32_t ni = 1;
	VkSwapchainKHR sc3 = VK_NULL_HANDLE;
	VkImageCreateInfo ii = { .sType = VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO, .imageType = VK_IMAGE_TYPE_2D, .format = VK_FORMAT_B8G8R8A8_UNORM, .extent = { 640, 400, 1 },
		.mipLevels = 1, .arrayLayers = 1, .samples = 1, .tiling = VK_IMAGE_TILING_OPTIMAL, .usage = VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT };
	VkImage img[8];
	if (present) {
		IP(vkCreateHeadlessSurfaceEXT); DP(vkCreateSwapchainKHR); DP(vkGetSwapchainImagesKHR);
		VkHeadlessSurfaceCreateInfoEXT hi = { .sType = VK_STRUCTURE_TYPE_HEADLESS_SURFACE_CREATE_INFO_EXT };
		VkSurfaceKHR surf; CK(vkCreateHeadlessSurfaceEXT(inst, &hi, NULL, &surf), "surface");
		VkSwapchainCreateInfoKHR sci = { .sType = VK_STRUCTURE_TYPE_SWAPCHAIN_CREATE_INFO_KHR, .surface = surf, .minImageCount = 3, .imageFormat = ii.format,
			.imageExtent = { 640, 400 }, .imageArrayLayers = 1, .imageUsage = ii.usage, .preTransform = VK_SURFACE_TRANSFORM_IDENTITY_BIT_KHR,
			.compositeAlpha = VK_COMPOSITE_ALPHA_OPAQUE_BIT_KHR, .presentMode = VK_PRESENT_MODE_FIFO_KHR };
		CK(vkCreateSwapchainKHR(dev, &sci, NULL, &sc3), "swapchain");
		ni = 8; CK(vkGetSwapchainImagesKHR(dev, sc3, &ni, img), "swapchain images");
	} else {
		CK(vkCreateImage(dev, &ii, NULL, &img[0]), "image");
		vkGetImageMemoryRequirements(dev, img[0], &mr);
		for (mt = 0; !(mr.memoryTypeBits & (1u << mt)); mt++) {}
		mai.allocationSize = mr.size; mai.memoryTypeIndex = mt;
		VkDeviceMemory imem; CK(vkAllocateMemory(dev, &mai, NULL, &imem), "image memory");
		CK(vkBindImageMemory(dev, img[0], imem, 0), "bind image");
	}
	VkImageView view[8];
	for (uint32_t i = 0; i < ni; i++) {
		VkImageViewCreateInfo vi = { .sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO, .image = img[i], .viewType = VK_IMAGE_VIEW_TYPE_2D, .format = ii.format,
			.subresourceRange = { VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1 } };
		CK(vkCreateImageView(dev, &vi, NULL, &view[i]), "view");
	}
	VkAttachmentDescription at = { .format = ii.format, .samples = 1, .loadOp = VK_ATTACHMENT_LOAD_OP_CLEAR, .storeOp = VK_ATTACHMENT_STORE_OP_STORE,
		.stencilLoadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE, .stencilStoreOp = VK_ATTACHMENT_STORE_OP_DONT_CARE, .finalLayout = VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL };
	VkAttachmentReference ar = { 0, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL };
	VkSubpassDescription sp = { .pipelineBindPoint = VK_PIPELINE_BIND_POINT_GRAPHICS, .colorAttachmentCount = 1, .pColorAttachments = &ar };
	VkRenderPassCreateInfo rpi = { .sType = VK_STRUCTURE_TYPE_RENDER_PASS_CREATE_INFO, .attachmentCount = 1, .pAttachments = &at, .subpassCount = 1, .pSubpasses = &sp };
	VkRenderPass rp; CK(vkCreateRenderPass(dev, &rpi, NULL, &rp), "render pass");
	VkFramebuffer fb[8];
	for (uint32_t i = 0; i < ni; i++) {
		VkFramebufferCreateInfo fi = { .sType = VK_STRUCTURE_TYPE_FRAMEBUFFER_CREATE_INFO, .renderPass = rp, .attachmentCount = 1, .pAttachments = &view[i], .width = 640, .height = 400, .layers = 1 };
		CK(vkCreateFramebuffer(dev, &fi, NULL, &fb[i]), "framebuffer");
	}
	VkShaderModule sm[2];
	for (int i = 0; i < 2; i++) {
		VkShaderModuleCreateInfo si = { .sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO, .codeSize = i ? sizeof frag_spv : sizeof vert_spv, .pCode = i ? frag_spv : vert_spv };
		CK(vkCreateShaderModule(dev, &si, NULL, &sm[i]), "shader");
	}
	VkPipelineShaderStageCreateInfo st[2] = {
		{ .sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .stage = VK_SHADER_STAGE_VERTEX_BIT, .module = sm[0], .pName = "main" },
		{ .sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .stage = VK_SHADER_STAGE_FRAGMENT_BIT, .module = sm[1], .pName = "main" } };
	VkPipelineVertexInputStateCreateInfo vs = { .sType = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO };
	VkPipelineInputAssemblyStateCreateInfo ia = { .sType = VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO, .topology = VK_PRIMITIVE_TOPOLOGY_TRIANGLE_LIST };
	VkPipelineViewportStateCreateInfo vps = { .sType = VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO, .viewportCount = 1, .scissorCount = 1 };
	VkPipelineRasterizationStateCreateInfo rs = { .sType = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO, .lineWidth = 1 };
	VkPipelineMultisampleStateCreateInfo ms = { .sType = VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO, .rasterizationSamples = 1 };
	VkPipelineColorBlendAttachmentState ba = { .colorWriteMask = 15 };
	VkPipelineColorBlendStateCreateInfo cbs = { .sType = VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO, .attachmentCount = 1, .pAttachments = &ba };
	VkDynamicState dy[2] = { VK_DYNAMIC_STATE_VIEWPORT, VK_DYNAMIC_STATE_SCISSOR };
	VkPipelineDynamicStateCreateInfo dsi = { .sType = VK_STRUCTURE_TYPE_PIPELINE_DYNAMIC_STATE_CREATE_INFO, .dynamicStateCount = 2, .pDynamicStates = dy };
	VkGraphicsPipelineCreateInfo gp = { .sType = VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO, .stageCount = 2, .pStages = st, .pVertexInputState = &vs, .pInputAssemblyState = &ia,
		.pViewportState = &vps, .pRasterizationState = &rs, .pMultisampleState = &ms, .pColorBlendState = &cbs, .pDynamicState = &dsi, .layout = pl, .renderPass = rp };
	VkPipeline pipe; CK(vkCreateGraphicsPipelines(dev, VK_NULL_HANDLE, 1, &gp, NULL, &pipe), "pipeline");

	VkCommandBufferBeginInfo cbi = { .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO };
	VkClearValue cv = { .color = { .float32 = { 0, 0, 0, 1 } } };
	VkRenderPassBeginInfo rb = { .sType = VK_STRUCTURE_TYPE_RENDER_PASS_BEGIN_INFO, .renderPass = rp, .renderArea = { { 0, 0 }, { 640, 400 } }, .clearValueCount = 1, .pClearValues = &cv };
	VkViewport vp = { 0, 0, 640, 400, 0, 1 };
	VkSubmitInfo sub = { .sType = VK_STRUCTURE_TYPE_SUBMIT_INFO, .commandBufferCount = 1, .pCommandBuffers = &cb };
	DP(vkAcquireNextImageKHR); DP(vkQueuePresentKHR);
	double secs = argc > 1 ? atof(argv[1]) : 10, t0 = now_ns();
	float pc[16] = { 0 };
	long f = 0;
	for (; now_ns() - t0 < secs * 1e9; f++) {
		uint32_t at_img = 0;
		if (present)
			CK(vkAcquireNextImageKHR(dev, sc3, UINT64_MAX, VK_NULL_HANDLE, VK_NULL_HANDLE, &at_img), "acquire");
		rb.framebuffer = fb[at_img];
		vkResetCommandBuffer(cb, 0); vkBeginCommandBuffer(cb, &cbi);
		vkCmdBeginRenderPass(cb, &rb, VK_SUBPASS_CONTENTS_INLINE);
		vkCmdBindPipeline(cb, VK_PIPELINE_BIND_POINT_GRAPHICS, pipe);
		vkCmdBindIndexBuffer(cb, buf, ioff, VK_INDEX_TYPE_UINT16);
		vkCmdSetViewport(cb, 0, 1, &vp);
		for (int i = 0; i < DRAWS; i++) {
			uint32_t off = (uint32_t)(i / PER) * PIECE + (uint32_t)(i % PER) * 512, o2 = off + 256;
			float *u = (float *)(map + off);
			for (int k = 0; k < 128; k++)
				u[k] = (float)(i * 7 + k + f);
			u[0] = (float)(i % 50) / 25 - 1; u[1] = (float)(i / 50) / 14 - 1; u[2] = 0.03f; /* where the triangle goes */
			vkCmdBindDescriptorSets(cb, VK_PIPELINE_BIND_POINT_GRAPHICS, pl, 0, 1, &ds[0], 1, &off);
			vkCmdBindDescriptorSets(cb, VK_PIPELINE_BIND_POINT_GRAPHICS, pl, 1, 1, &ds[1], 1, &o2);
			pc[0] = (float)i;
			vkCmdPushConstants(cb, pl, VK_SHADER_STAGE_VERTEX_BIT, 0, 64, pc);
			VkRect2D sc = { { 0, i & 1 }, { 640, 398 } };
			vkCmdSetScissor(cb, 0, 1, &sc);
			vkCmdDrawIndexed(cb, 3, 1, 0, 0, 0);
		}
		vkCmdEndRenderPass(cb); vkEndCommandBuffer(cb);
		CK(vkQueueSubmit(q, 1, &sub, VK_NULL_HANDLE), "submit");
		if (present) {
			VkPresentInfoKHR pi = { .sType = VK_STRUCTURE_TYPE_PRESENT_INFO_KHR, .swapchainCount = 1, .pSwapchains = &sc3, .pImageIndices = &at_img };
			CK(vkQueuePresentKHR(q, &pi), "present");
		}
	}
	CK(vkDeviceWaitIdle(dev), "wait idle");
	printf("frames %ld in %.2f s\n", f, (now_ns() - t0) / 1e9);
	return 0;
}
