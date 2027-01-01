// SPDX-License-Identifier: MIT
// Item KWVK-D3D9-B (path D rows 4-6): draws with the three new features on kwvk and reads the pixels back. Talks to the
// ICD without the loader (as tests/vk-lost/lost.c). Target: 32x32 RGBA8, cleared to black, one red triangle.
// Prints one line per check, "D3D9B <name> ...", and "D3D9B end" (tests/kwvk-d3d9b-page.mjs reads them):
//   feat   the three features as reported (1/0)
//   fill   polygon mode FILL: lit pixels
//   line   polygon mode LINE, no indices: lit, lit pixels more than 2 from the filled triangle's edge (inner), centre pixel
//   linei  the same with a 16-bit index buffer (built into a line list by a compute pass in the page)
//   point  polygon mode POINT: lit pixels
//   cull   a cull distance of -1 at every vertex: lit pixels; cullp: +1 (drawn whole)
//   store  a write-only storage image without format, the view R32_SFLOAT: texels that read back right out of 16
//   loc    KWVK-7A: vertex inputs at locations 20 and 17, an output at 18: pixels lit blue, the centre pixel's r g b
#define VK_NO_PROTOTYPES
#include <vulkan/vulkan.h>
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define N 32
static PFN_vkGetInstanceProcAddr gipa;
static VkInstance inst;
static VkDevice dev;
static VkPhysicalDevice pd;
static VkPhysicalDeviceMemoryProperties mp;
#define IP(name) static PFN_##name name; name = (PFN_##name)gipa(inst, #name)
#define DP(name) name = (PFN_##name)vkGetDeviceProcAddr(dev, #name)
#define CK(x) do { VkResult r_ = (x); if (r_ != VK_SUCCESS) { printf("D3D9B fail %s = %d\n", #x, r_); exit(1); } } while (0)
static PFN_vkGetDeviceProcAddr vkGetDeviceProcAddr;
static PFN_vkCreateShaderModule vkCreateShaderModule;
static PFN_vkCreateGraphicsPipelines vkCreateGraphicsPipelines;
static PFN_vkCreateComputePipelines vkCreateComputePipelines;
static PFN_vkCreateBuffer vkCreateBuffer;
static PFN_vkCreateImage vkCreateImage;
static PFN_vkGetBufferMemoryRequirements vkGetBufferMemoryRequirements;
static PFN_vkGetImageMemoryRequirements vkGetImageMemoryRequirements;
static PFN_vkAllocateMemory vkAllocateMemory;
static PFN_vkBindBufferMemory vkBindBufferMemory;
static PFN_vkBindImageMemory vkBindImageMemory;
static PFN_vkMapMemory vkMapMemory;
static PFN_vkBeginCommandBuffer vkBeginCommandBuffer;
static PFN_vkEndCommandBuffer vkEndCommandBuffer;
static PFN_vkQueueSubmit vkQueueSubmit;
static PFN_vkQueueWaitIdle vkQueueWaitIdle;
static PFN_vkCmdBeginRenderPass vkCmdBeginRenderPass;
static PFN_vkCmdEndRenderPass vkCmdEndRenderPass;
static PFN_vkCmdBindPipeline vkCmdBindPipeline;
static PFN_vkCmdPushConstants vkCmdPushConstants;
static PFN_vkCmdDraw vkCmdDraw;
static PFN_vkCmdDrawIndexed vkCmdDrawIndexed;
static PFN_vkCmdBindIndexBuffer vkCmdBindIndexBuffer;
static PFN_vkCmdCopyImageToBuffer vkCmdCopyImageToBuffer;
static PFN_vkCmdPipelineBarrier vkCmdPipelineBarrier;
static PFN_vkCmdBindDescriptorSets vkCmdBindDescriptorSets;
static PFN_vkCmdDispatch vkCmdDispatch;
static PFN_vkCmdBindVertexBuffers vkCmdBindVertexBuffers;

static uint32_t memtype(uint32_t bits, VkMemoryPropertyFlags want)
{
	for (uint32_t i = 0; i < mp.memoryTypeCount; i++)
		if ((bits >> i & 1) && (mp.memoryTypes[i].propertyFlags & want) == want) return i;
	for (uint32_t i = 0; i < mp.memoryTypeCount; i++)
		if (bits >> i & 1) return i;
	return 0;
}
static void *hostbuf(VkDeviceSize size, VkBufferUsageFlags usage, VkBuffer *b)
{
	VkBufferCreateInfo c = { .sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO, .size = size, .usage = usage };
	CK(vkCreateBuffer(dev, &c, NULL, b));
	VkMemoryRequirements mr; vkGetBufferMemoryRequirements(dev, *b, &mr);
	VkMemoryAllocateInfo a = { .sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO, .allocationSize = mr.size,
		.memoryTypeIndex = memtype(mr.memoryTypeBits, VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT) };
	VkDeviceMemory m; void *p;
	CK(vkAllocateMemory(dev, &a, NULL, &m));
	CK(vkBindBufferMemory(dev, *b, m, 0));
	CK(vkMapMemory(dev, m, 0, VK_WHOLE_SIZE, 0, &p));
	return p;
}
static VkImage image(VkFormat f, VkImageUsageFlags usage)
{
	VkImageCreateInfo c = { .sType = VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO, .imageType = VK_IMAGE_TYPE_2D, .format = f,
		.extent = { N, N, 1 }, .mipLevels = 1, .arrayLayers = 1, .samples = VK_SAMPLE_COUNT_1_BIT,
		.tiling = VK_IMAGE_TILING_OPTIMAL, .usage = usage };
	VkImage i; CK(vkCreateImage(dev, &c, NULL, &i));
	VkMemoryRequirements mr; vkGetImageMemoryRequirements(dev, i, &mr);
	VkMemoryAllocateInfo a = { .sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO, .allocationSize = mr.size,
		.memoryTypeIndex = memtype(mr.memoryTypeBits, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT) };
	VkDeviceMemory m; CK(vkAllocateMemory(dev, &a, NULL, &m));
	CK(vkBindImageMemory(dev, i, m, 0));
	return i;
}
static VkShaderModule shader(const uint32_t *code, size_t size)
{
	VkShaderModuleCreateInfo c = { .sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO, .codeSize = size, .pCode = code };
	VkShaderModule m; CK(vkCreateShaderModule(dev, &c, NULL, &m));
	return m;
}

static VkRenderPass rp;
static VkPipelineLayout gl;
static const VkPipelineVertexInputStateCreateInfo *vin; // the next pipelines' vertex input (none when NULL)
static VkBuffer vbuf; // bound at each draw when set
static VkPipeline pipeline(VkShaderModule vs, VkShaderModule fs, VkPolygonMode mode)
{
	VkPipelineShaderStageCreateInfo st[2] = {
		{ .sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .stage = VK_SHADER_STAGE_VERTEX_BIT, .module = vs, .pName = "main" },
		{ .sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .stage = VK_SHADER_STAGE_FRAGMENT_BIT, .module = fs, .pName = "main" } };
	VkPipelineVertexInputStateCreateInfo vi = { .sType = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO };
	VkPipelineInputAssemblyStateCreateInfo ia = { .sType = VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO,
		.topology = VK_PRIMITIVE_TOPOLOGY_TRIANGLE_LIST };
	VkViewport v = { 0, 0, N, N, 0, 1 };
	VkRect2D sc = { { 0, 0 }, { N, N } };
	VkPipelineViewportStateCreateInfo vp = { .sType = VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO,
		.viewportCount = 1, .pViewports = &v, .scissorCount = 1, .pScissors = &sc };
	VkPipelineRasterizationStateCreateInfo rs = { .sType = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO,
		.polygonMode = mode, .cullMode = VK_CULL_MODE_NONE, .lineWidth = 1 };
	VkPipelineMultisampleStateCreateInfo ms = { .sType = VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO,
		.rasterizationSamples = VK_SAMPLE_COUNT_1_BIT };
	VkPipelineColorBlendAttachmentState ba = { .colorWriteMask = 15 };
	VkPipelineColorBlendStateCreateInfo cb = { .sType = VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO,
		.attachmentCount = 1, .pAttachments = &ba };
	VkGraphicsPipelineCreateInfo c = { .sType = VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO, .stageCount = 2, .pStages = st,
		.pVertexInputState = vin ? vin : &vi, .pInputAssemblyState = &ia, .pViewportState = &vp, .pRasterizationState = &rs,
		.pMultisampleState = &ms, .pColorBlendState = &cb, .layout = gl, .renderPass = rp };
	VkPipeline p; CK(vkCreateGraphicsPipelines(dev, VK_NULL_HANDLE, 1, &c, NULL, &p));
	return p;
}

static VkQueue q;
static VkCommandBuffer cb;
static VkFramebuffer fb;
static VkImage color;
static VkBuffer rb, ib;
static uint8_t *px;
static uint8_t filled[N * N];
// draws the triangle with pipeline p (indexed: 3 indices from ib), returns the lit pixels; lit[] gets the mask
static int draw(VkPipeline p, int indexed, float cull, uint8_t *lit)
{
	VkCommandBufferBeginInfo bi = { .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO };
	CK(vkBeginCommandBuffer(cb, &bi));
	VkClearValue clear = { .color = { { 0, 0, 0, 0 } } };
	VkRenderPassBeginInfo rbi = { .sType = VK_STRUCTURE_TYPE_RENDER_PASS_BEGIN_INFO, .renderPass = rp, .framebuffer = fb,
		.renderArea = { { 0, 0 }, { N, N } }, .clearValueCount = 1, .pClearValues = &clear };
	vkCmdBeginRenderPass(cb, &rbi, VK_SUBPASS_CONTENTS_INLINE);
	vkCmdBindPipeline(cb, VK_PIPELINE_BIND_POINT_GRAPHICS, p);
	vkCmdPushConstants(cb, gl, VK_SHADER_STAGE_VERTEX_BIT, 0, 4, &cull);
	VkDeviceSize vo = 0;
	if (vbuf) vkCmdBindVertexBuffers(cb, 0, 1, &vbuf, &vo);
	if (indexed) {
		vkCmdBindIndexBuffer(cb, ib, 0, VK_INDEX_TYPE_UINT16);
		vkCmdDrawIndexed(cb, 3, 1, 0, 0, 0);
	} else vkCmdDraw(cb, 3, 1, 0, 0);
	vkCmdEndRenderPass(cb);
	VkBufferImageCopy r = { .imageSubresource = { VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1 }, .imageExtent = { N, N, 1 } };
	vkCmdCopyImageToBuffer(cb, color, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, rb, 1, &r);
	CK(vkEndCommandBuffer(cb));
	VkSubmitInfo si = { .sType = VK_STRUCTURE_TYPE_SUBMIT_INFO, .commandBufferCount = 1, .pCommandBuffers = &cb };
	CK(vkQueueSubmit(q, 1, &si, VK_NULL_HANDLE));
	CK(vkQueueWaitIdle(q));
	int n = 0;
	for (int i = 0; i < N * N; i++) {
		lit[i] = px[i * 4] > 128;
		n += lit[i];
	}
	return n;
}
// lit pixels farther than 2 pixels from any unlit pixel of the filled triangle
static int inner(const uint8_t *lit)
{
	int n = 0;
	for (int y = 0; y < N; y++)
		for (int x = 0; x < N; x++) {
			if (!lit[y * N + x]) continue;
			int in = 1;
			for (int dy = -2; dy <= 2 && in; dy++)
				for (int dx = -2; dx <= 2 && in; dx++) {
					int a = x + dx, b = y + dy;
					if (a < 0 || b < 0 || a >= N || b >= N || !filled[b * N + a]) in = 0;
				}
			n += in;
		}
	return n;
}

int main(void)
{
	setvbuf(stdout, NULL, _IOLBF, 0);
	void *lib = dlopen("/usr/lib/kw/libvulkan_kw.so", RTLD_NOW);
	if (!lib) { printf("D3D9B fail %s\n", dlerror()); return 1; }
	gipa = (PFN_vkGetInstanceProcAddr)dlsym(lib, "vk_icdGetInstanceProcAddr");
	PFN_vkCreateInstance vkCreateInstance = (PFN_vkCreateInstance)gipa(NULL, "vkCreateInstance");
	VkApplicationInfo ai = { .sType = VK_STRUCTURE_TYPE_APPLICATION_INFO, .apiVersion = VK_API_VERSION_1_1 };
	VkInstanceCreateInfo ici = { .sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO, .pApplicationInfo = &ai };
	CK(vkCreateInstance(&ici, NULL, &inst));
	IP(vkEnumeratePhysicalDevices); IP(vkCreateDevice); IP(vkGetPhysicalDeviceMemoryProperties); IP(vkGetPhysicalDeviceFeatures);
	vkGetDeviceProcAddr = (PFN_vkGetDeviceProcAddr)gipa(inst, "vkGetDeviceProcAddr");
	uint32_t np = 1;
	vkEnumeratePhysicalDevices(inst, &np, &pd);
	if (!np) { printf("D3D9B fail no device\n"); return 1; }
	vkGetPhysicalDeviceMemoryProperties(pd, &mp);
	VkPhysicalDeviceFeatures f;
	vkGetPhysicalDeviceFeatures(pd, &f);
	printf("D3D9B feat fill=%u cull=%u store=%u\n", f.fillModeNonSolid, f.shaderCullDistance, f.shaderStorageImageWriteWithoutFormat);
	VkPhysicalDeviceFeatures en = { .fillModeNonSolid = f.fillModeNonSolid, .shaderCullDistance = f.shaderCullDistance,
		.shaderStorageImageWriteWithoutFormat = f.shaderStorageImageWriteWithoutFormat };
	float prio = 1;
	VkDeviceQueueCreateInfo qci = { .sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO, .queueCount = 1, .pQueuePriorities = &prio };
	VkDeviceCreateInfo dci = { .sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO, .queueCreateInfoCount = 1, .pQueueCreateInfos = &qci,
		.pEnabledFeatures = &en };
	CK(vkCreateDevice(pd, &dci, NULL, &dev));
	PFN_vkGetDeviceQueue vkGetDeviceQueue; DP(vkGetDeviceQueue);
	PFN_vkCreateCommandPool vkCreateCommandPool; DP(vkCreateCommandPool);
	PFN_vkAllocateCommandBuffers vkAllocateCommandBuffers; DP(vkAllocateCommandBuffers);
	PFN_vkCreateRenderPass vkCreateRenderPass; DP(vkCreateRenderPass);
	PFN_vkCreateFramebuffer vkCreateFramebuffer; DP(vkCreateFramebuffer);
	PFN_vkCreateImageView vkCreateImageView; DP(vkCreateImageView);
	PFN_vkCreatePipelineLayout vkCreatePipelineLayout; DP(vkCreatePipelineLayout);
	PFN_vkCreateDescriptorSetLayout vkCreateDescriptorSetLayout; DP(vkCreateDescriptorSetLayout);
	PFN_vkCreateDescriptorPool vkCreateDescriptorPool; DP(vkCreateDescriptorPool);
	PFN_vkAllocateDescriptorSets vkAllocateDescriptorSets; DP(vkAllocateDescriptorSets);
	PFN_vkUpdateDescriptorSets vkUpdateDescriptorSets; DP(vkUpdateDescriptorSets);
	DP(vkCreateShaderModule); DP(vkCreateGraphicsPipelines); DP(vkCreateComputePipelines); DP(vkCreateBuffer); DP(vkCreateImage);
	DP(vkGetBufferMemoryRequirements); DP(vkGetImageMemoryRequirements); DP(vkAllocateMemory); DP(vkBindBufferMemory);
	DP(vkBindImageMemory); DP(vkMapMemory); DP(vkBeginCommandBuffer); DP(vkEndCommandBuffer); DP(vkQueueSubmit);
	DP(vkQueueWaitIdle); DP(vkCmdBeginRenderPass); DP(vkCmdEndRenderPass); DP(vkCmdBindPipeline); DP(vkCmdPushConstants);
	DP(vkCmdDraw); DP(vkCmdDrawIndexed); DP(vkCmdBindIndexBuffer); DP(vkCmdCopyImageToBuffer); DP(vkCmdPipelineBarrier);
	DP(vkCmdBindDescriptorSets); DP(vkCmdDispatch); DP(vkCmdBindVertexBuffers);
	vkGetDeviceQueue(dev, 0, 0, &q);
	VkCommandPoolCreateInfo cpi = { .sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO, .flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT };
	VkCommandPool pool; CK(vkCreateCommandPool(dev, &cpi, NULL, &pool));
	VkCommandBufferAllocateInfo cai = { .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO, .commandPool = pool,
		.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY, .commandBufferCount = 1 };
	CK(vkAllocateCommandBuffers(dev, &cai, &cb));

	color = image(VK_FORMAT_R8G8B8A8_UNORM, VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT);
	VkImageViewCreateInfo vci = { .sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO, .image = color, .viewType = VK_IMAGE_VIEW_TYPE_2D,
		.format = VK_FORMAT_R8G8B8A8_UNORM, .subresourceRange = { VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1 } };
	VkImageView cv; CK(vkCreateImageView(dev, &vci, NULL, &cv));
	VkAttachmentDescription ad = { .format = VK_FORMAT_R8G8B8A8_UNORM, .samples = VK_SAMPLE_COUNT_1_BIT,
		.loadOp = VK_ATTACHMENT_LOAD_OP_CLEAR, .storeOp = VK_ATTACHMENT_STORE_OP_STORE,
		.stencilLoadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE, .stencilStoreOp = VK_ATTACHMENT_STORE_OP_DONT_CARE,
		.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED, .finalLayout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL };
	VkAttachmentReference ar = { 0, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL };
	VkSubpassDescription sd = { .pipelineBindPoint = VK_PIPELINE_BIND_POINT_GRAPHICS, .colorAttachmentCount = 1, .pColorAttachments = &ar };
	VkRenderPassCreateInfo rpi = { .sType = VK_STRUCTURE_TYPE_RENDER_PASS_CREATE_INFO, .attachmentCount = 1, .pAttachments = &ad,
		.subpassCount = 1, .pSubpasses = &sd };
	CK(vkCreateRenderPass(dev, &rpi, NULL, &rp));
	VkFramebufferCreateInfo fbi = { .sType = VK_STRUCTURE_TYPE_FRAMEBUFFER_CREATE_INFO, .renderPass = rp, .attachmentCount = 1,
		.pAttachments = &cv, .width = N, .height = N, .layers = 1 };
	CK(vkCreateFramebuffer(dev, &fbi, NULL, &fb));
	VkPushConstantRange pcr = { VK_SHADER_STAGE_VERTEX_BIT, 0, 4 };
	VkPipelineLayoutCreateInfo pli = { .sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO, .pushConstantRangeCount = 1, .pPushConstantRanges = &pcr };
	CK(vkCreatePipelineLayout(dev, &pli, NULL, &gl));
	px = hostbuf(N * N * 4, VK_BUFFER_USAGE_TRANSFER_DST_BIT, &rb);
	uint16_t *ix = hostbuf(64, VK_BUFFER_USAGE_INDEX_BUFFER_BIT, &ib);
	ix[0] = 0, ix[1] = 1, ix[2] = 2;

	VkShaderModule tri = shader(spv_tri_vert, sizeof spv_tri_vert), red = shader(spv_red_frag, sizeof spv_red_frag);
	uint8_t lit[N * N];
	int fill = draw(pipeline(tri, red, VK_POLYGON_MODE_FILL), 0, 0, filled);
	printf("D3D9B fill lit=%d\n", fill);
	if (f.fillModeNonSolid) {
		VkPipeline pl = pipeline(tri, red, VK_POLYGON_MODE_LINE);
		int n = draw(pl, 0, 0, lit);
		printf("D3D9B line lit=%d inner=%d centre=%d\n", n, inner(lit), lit[12 * N + 16]);
		n = draw(pl, 1, 0, lit);
		printf("D3D9B linei lit=%d inner=%d centre=%d\n", n, inner(lit), lit[12 * N + 16]);
		n = draw(pipeline(tri, red, VK_POLYGON_MODE_POINT), 0, 0, lit);
		printf("D3D9B point lit=%d\n", n);
	}
	if (f.shaderCullDistance) {
		VkPipeline pc = pipeline(shader(spv_cull_vert, sizeof spv_cull_vert), red, VK_POLYGON_MODE_FILL);
		printf("D3D9B cull lit=%d\n", draw(pc, 0, -1, lit));
		printf("D3D9B cullp lit=%d\n", draw(pc, 0, 1, lit));
	}
	if (f.shaderStorageImageWriteWithoutFormat) {
		VkImage si = image(VK_FORMAT_R32_SFLOAT, VK_IMAGE_USAGE_STORAGE_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT);
		VkImageViewCreateInfo svi = vci;
		svi.image = si, svi.format = VK_FORMAT_R32_SFLOAT;
		VkImageView sv; CK(vkCreateImageView(dev, &svi, NULL, &sv));
		VkDescriptorSetLayoutBinding b = { 0, VK_DESCRIPTOR_TYPE_STORAGE_IMAGE, 1, VK_SHADER_STAGE_COMPUTE_BIT, NULL };
		VkDescriptorSetLayoutCreateInfo dli = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO, .bindingCount = 1, .pBindings = &b };
		VkDescriptorSetLayout dl; CK(vkCreateDescriptorSetLayout(dev, &dli, NULL, &dl));
		VkDescriptorPoolSize ps = { VK_DESCRIPTOR_TYPE_STORAGE_IMAGE, 1 };
		VkDescriptorPoolCreateInfo dpi = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO, .maxSets = 1, .poolSizeCount = 1, .pPoolSizes = &ps };
		VkDescriptorPool dp; CK(vkCreateDescriptorPool(dev, &dpi, NULL, &dp));
		VkDescriptorSetAllocateInfo dai = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO, .descriptorPool = dp,
			.descriptorSetCount = 1, .pSetLayouts = &dl };
		VkDescriptorSet ds; CK(vkAllocateDescriptorSets(dev, &dai, &ds));
		VkDescriptorImageInfo dii = { VK_NULL_HANDLE, sv, VK_IMAGE_LAYOUT_GENERAL };
		VkWriteDescriptorSet wr = { .sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, .dstSet = ds, .descriptorCount = 1,
			.descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_IMAGE, .pImageInfo = &dii };
		vkUpdateDescriptorSets(dev, 1, &wr, 0, NULL);
		VkPipelineLayoutCreateInfo cli = { .sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO, .setLayoutCount = 1, .pSetLayouts = &dl };
		VkPipelineLayout cl; CK(vkCreatePipelineLayout(dev, &cli, NULL, &cl));
		VkComputePipelineCreateInfo cpci = { .sType = VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO, .layout = cl,
			.stage = { .sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .stage = VK_SHADER_STAGE_COMPUTE_BIT,
				.module = shader(spv_sw_comp, sizeof spv_sw_comp), .pName = "main" } };
		VkPipeline cp; CK(vkCreateComputePipelines(dev, VK_NULL_HANDLE, 1, &cpci, NULL, &cp));
		VkCommandBufferBeginInfo bi = { .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO };
		CK(vkBeginCommandBuffer(cb, &bi));
		VkImageMemoryBarrier ib0 = { .sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER, .dstAccessMask = VK_ACCESS_SHADER_WRITE_BIT,
			.oldLayout = VK_IMAGE_LAYOUT_UNDEFINED, .newLayout = VK_IMAGE_LAYOUT_GENERAL, .image = si,
			.srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED, .dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED,
			.subresourceRange = { VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1 } };
		vkCmdPipelineBarrier(cb, VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT, 0, 0, NULL, 0, NULL, 1, &ib0);
		vkCmdBindPipeline(cb, VK_PIPELINE_BIND_POINT_COMPUTE, cp);
		vkCmdBindDescriptorSets(cb, VK_PIPELINE_BIND_POINT_COMPUTE, cl, 0, 1, &ds, 0, NULL);
		vkCmdDispatch(cb, 1, 1, 1);
		VkImageMemoryBarrier ib1 = ib0;
		ib1.srcAccessMask = VK_ACCESS_SHADER_WRITE_BIT, ib1.dstAccessMask = VK_ACCESS_TRANSFER_READ_BIT;
		ib1.oldLayout = VK_IMAGE_LAYOUT_GENERAL, ib1.newLayout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;
		vkCmdPipelineBarrier(cb, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 0, NULL, 0, NULL, 1, &ib1);
		VkBufferImageCopy r = { .bufferRowLength = N, .imageSubresource = { VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1 }, .imageExtent = { 4, 4, 1 } };
		vkCmdCopyImageToBuffer(cb, si, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, rb, 1, &r);
		CK(vkEndCommandBuffer(cb));
		VkSubmitInfo si2 = { .sType = VK_STRUCTURE_TYPE_SUBMIT_INFO, .commandBufferCount = 1, .pCommandBuffers = &cb };
		CK(vkQueueSubmit(q, 1, &si2, VK_NULL_HANDLE));
		CK(vkQueueWaitIdle(q));
		const float *v = (const float *)px;
		int good = 0;
		for (int y = 0; y < 4; y++)
			for (int x = 0; x < 4; x++) good += v[y * N + x] == x + 0.25f + 10.0f * y;
		printf("D3D9B store good=%d/16 first=%g last=%g\n", good, v[0], v[3 * N + 3]);
	}
	{
		// KWVK-7A: position at location 20, colour (RGBA8, blue) at 17, one attribute at 25 that the shader does not read
		uint8_t *vb = hostbuf(64, VK_BUFFER_USAGE_VERTEX_BUFFER_BIT, &vbuf);
		const float xy[3][2] = { { -0.8f, -0.8f }, { 0.8f, -0.8f }, { 0.0f, 0.8f } };
		const uint8_t blue[4] = { 0, 0, 255, 255 };
		for (int i = 0; i < 3; i++) memcpy(vb + 12 * i, xy[i], 8), memcpy(vb + 12 * i + 8, blue, 4);
		VkVertexInputBindingDescription vbd = { 0, 12, VK_VERTEX_INPUT_RATE_VERTEX };
		VkVertexInputAttributeDescription va[3] = { { 20, 0, VK_FORMAT_R32G32_SFLOAT, 0 }, { 17, 0, VK_FORMAT_R8G8B8A8_UNORM, 8 },
			{ 25, 0, VK_FORMAT_R32_SFLOAT, 0 } };
		VkPipelineVertexInputStateCreateInfo lvi = { .sType = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO,
			.vertexBindingDescriptionCount = 1, .pVertexBindingDescriptions = &vbd, .vertexAttributeDescriptionCount = 3,
			.pVertexAttributeDescriptions = va };
		vin = &lvi;
		VkPipeline pl = pipeline(shader(spv_loc_vert, sizeof spv_loc_vert), shader(spv_loc_frag, sizeof spv_loc_frag), VK_POLYGON_MODE_FILL);
		vin = NULL;
		draw(pl, 0, 0, lit);
		int n = 0;
		for (int i = 0; i < N * N; i++) n += px[i * 4 + 2] > 128 && px[i * 4] < 128;
		const uint8_t *c = px + (12 * N + 16) * 4;
		printf("D3D9B loc lit=%d r=%d g=%d b=%d\n", n, c[0], c[1], c[2]);
		vbuf = VK_NULL_HANDLE;
	}
	printf("D3D9B end\n");
	return 0;
}
